import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import sharp from 'sharp';
import { createApp, type AppInstance } from '../src/app.js';

interface TestHarness {
  instance: AppInstance;
  baseUrl: string;
  tempDir: string;
  dispatchedReplies: Array<{ alertId: string; ownerReplyToken: string; ownerPhone: string }>;
  close: () => Promise<void>;
}

async function createTestHarness(scanLimit = 3): Promise<TestHarness> {
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'parkping-test-'));
  const dispatchedReplies: Array<{
    alertId: string;
    ownerReplyToken: string;
    ownerPhone: string;
  }> = [];

  const instance = createApp({
    configOverrides: {
      dbPath: path.join(tempDir, 'test.sqlite'),
      uploadDir: path.join(tempDir, 'uploads'),
      sessionSecret: 'test-secret-key-for-automated-suite-only',
      frontendOrigin: 'http://localhost:5173',
      telegramBotUsername: 'ParkPingTestBot',
      scanAlertLimitPerWindow: scanLimit,
      scanAlertWindowMs: 60_000,
    },
    notificationDispatcher: async ({ owner, alert }) => {
      dispatchedReplies.push({
        alertId: alert.id,
        ownerReplyToken: alert.owner_reply_token,
        ownerPhone: owner.phone,
      });
      return owner.telegram_chat_id ? ['in_app', 'telegram'] : ['in_app'];
    },
  });

  const server = instance.app.listen(0, '127.0.0.1');
  await new Promise<void>((resolve) => server.once('listening', () => resolve()));
  const address = server.address() as AddressInfo;
  const baseUrl = `http://127.0.0.1:${address.port}`;

  return {
    instance,
    baseUrl,
    tempDir,
    dispatchedReplies,
    close: async () => {
      await new Promise<void>((resolve, reject) =>
        server.close((err) => (err ? reject(err) : resolve()))
      );
      instance.close();
      await fs.rm(tempDir, { recursive: true, force: true });
    },
  };
}

describe('ParkPing Backend Privacy & API Suite', () => {
  let harness: TestHarness;

  before(async () => {
    harness = await createTestHarness(3);
  });

  after(async () => {
    await harness.close();
  });

  it('health endpoint returns ok', async () => {
    const res = await fetch(`${harness.baseUrl}/api/health`);
    assert.equal(res.status, 200);
    const json = (await res.json()) as { ok: boolean; service: string };
    assert.equal(json.ok, true);
    assert.equal(json.service, 'parkping-backend');
  });

  it('supports atomic onboarding with EXIF-stripped photo and rejects non-images', async () => {
    // 1. Reject disguised malicious non-image upload
    const badForm = new FormData();
    badForm.set('name', 'Aarav Sharma');
    badForm.set('phone', '9811122233');
    badForm.set('password', '1234');
    badForm.set('plateNumber', 'DL01AB1234');
    badForm.set('vehicleType', 'car');
    badForm.set('vehicleLabel', 'White Swift');
    badForm.set(
      'photo',
      new Blob([Buffer.from('<script>alert("xss")</script>')], { type: 'image/jpeg' }),
      'bad.jpg'
    );

    const badRes = await fetch(`${harness.baseUrl}/api/onboarding`, {
      method: 'POST',
      body: badForm,
    });
    assert.equal(badRes.status, 400);
    const badJson = (await badRes.json()) as { error: { code: string } };
    assert.equal(badJson.error.code, 'INVALID_IMAGE');

    // 2. Real JPEG with embedded EXIF tags should be stripped cleanly
    const jpegWithExif = await sharp({
      create: {
        width: 400,
        height: 300,
        channels: 3,
        background: { r: 220, g: 230, b: 245 },
      },
    })
      .jpeg({ quality: 90 })
      .withExif({
        IFD0: {
          Make: 'SecretPhoneGPS',
          Copyright: 'PrivateHomeLocation99',
        },
      })
      .toBuffer();

    const goodForm = new FormData();
    goodForm.set('name', 'Rahul Sharma');
    goodForm.set('phone', '9876543210');
    goodForm.set('email', 'rahul.private@example.com');
    goodForm.set('password', 'pin9876');
    goodForm.set('plateNumber', 'dl 01 ab 1234');
    goodForm.set('vehicleType', 'car');
    goodForm.set('vehicleLabel', 'White Swift Dzire');
    goodForm.set(
      'photo',
      new Blob([new Uint8Array(jpegWithExif)], { type: 'image/jpeg' }),
      'car.jpg'
    );

    const okRes = await fetch(`${harness.baseUrl}/api/onboarding`, {
      method: 'POST',
      body: goodForm,
    });
    assert.equal(okRes.status, 201);
    const okJson = (await okRes.json()) as {
      token: string;
      user: { phone: string; name: string };
      vehicle: { id: string; qrToken: string; photoUrl: string | null; maskedPlate: string };
    };

    assert.ok(okJson.token);
    assert.equal(okJson.user.phone, '+919876543210');
    assert.equal(okJson.vehicle.maskedPlate, 'DL •• •• 1234');
    assert.ok(okJson.vehicle.photoUrl?.startsWith('/uploads/vehicles/'));

    // Verify stored photo is stripped of EXIF and accessible over HTTP
    const imgRes = await fetch(`${harness.baseUrl}${okJson.vehicle.photoUrl}`);
    assert.equal(imgRes.status, 200);
    const imgBytes = Buffer.from(await imgRes.arrayBuffer());
    const meta = await sharp(imgBytes).metadata();
    assert.equal(meta.format, 'webp');
    assert.equal(meta.exif, undefined);
    assert.equal(imgBytes.includes(Buffer.from('SecretPhoneGPS')), false);
    assert.equal(imgBytes.includes(Buffer.from('PrivateHomeLocation99')), false);
  });

  it('enforces zero PII leak on public scan, supports QR pause/regenerate and 2-way replies', async () => {
    // Login with normalized phone format
    const loginRes = await fetch(`${harness.baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ phone: '+91 98765 43210', password: 'pin9876' }),
    });
    assert.equal(loginRes.status, 200);
    const loginJson = (await loginRes.json()) as { token: string };
    const ownerToken = loginJson.token;

    // Fetch owner vehicles
    const listRes = await fetch(`${harness.baseUrl}/api/vehicles`, {
      headers: { Authorization: `Bearer ${ownerToken}` },
    });
    assert.equal(listRes.status, 200);
    const listJson = (await listRes.json()) as {
      vehicles: Array<{ id: string; qrToken: string }>;
    };
    assert.equal(listJson.vehicles.length, 1);
    const vehicle = listJson.vehicles[0]!;

    // Public scan must NEVER leak phone, email, or full name
    const scanRes = await fetch(`${harness.baseUrl}/api/scan/${vehicle.qrToken}`);
    assert.equal(scanRes.status, 200);
    const scanText = await scanRes.text();
    assert.equal(scanText.includes('9876543210'), false);
    assert.equal(scanText.includes('rahul.private@example.com'), false);
    assert.equal(scanText.includes('Rahul Sharma'), false);

    const scanBody = JSON.parse(scanText) as {
      displayPlate: string;
      ownerDisplayName: string | null;
      isActive: boolean;
    };
    assert.equal(scanBody.displayPlate, 'DL •• •• 1234');
    assert.equal(scanBody.ownerDisplayName, null);
    assert.equal(scanBody.isActive, true);

    // Enable showOwnerFirstName -> ONLY first name allowed
    const patchRes = await fetch(`${harness.baseUrl}/api/vehicles/${vehicle.id}`, {
      method: 'PATCH',
      headers: {
        Authorization: `Bearer ${ownerToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ showOwnerFirstName: true }),
    });
    assert.equal(patchRes.status, 200);

    const scanWithFirstName = (await (
      await fetch(`${harness.baseUrl}/api/scan/${vehicle.qrToken}`)
    ).json()) as { ownerDisplayName: string | null };
    assert.equal(scanWithFirstName.ownerDisplayName, 'Rahul');

    // Pause QR -> alerts blocked with 409
    await fetch(`${harness.baseUrl}/api/vehicles/${vehicle.id}`, {
      method: 'PATCH',
      headers: {
        Authorization: `Bearer ${ownerToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ isActive: false, pausedMessage: 'Parked at home' }),
    });
    const pausedAlertRes = await fetch(
      `${harness.baseUrl}/api/scan/${vehicle.qrToken}/alert`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ reasonCode: 'blocking_exit' }),
      }
    );
    assert.equal(pausedAlertRes.status, 409);

    // Resume QR
    await fetch(`${harness.baseUrl}/api/vehicles/${vehicle.id}`, {
      method: 'PATCH',
      headers: {
        Authorization: `Bearer ${ownerToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ isActive: true, pausedMessage: null }),
    });

    // Send anonymous alert
    const alertRes = await fetch(`${harness.baseUrl}/api/scan/${vehicle.qrToken}/alert`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        reasonCode: 'blocking_exit',
        message: 'Need to leave for office, please move',
        scannerHint: 'Silver Honda behind you',
      }),
    });
    assert.equal(alertRes.status, 201);
    const alertText = await alertRes.text();
    assert.equal(alertText.includes('9876543210'), false);
    const alertJson = JSON.parse(alertText) as {
      alertId: string;
      scannerViewToken: string;
      status: string;
    };
    assert.equal(alertJson.status, 'sent');

    // Poll without viewToken -> 403
    const forbiddenPoll = await fetch(
      `${harness.baseUrl}/api/scan/${vehicle.qrToken}/alerts/${alertJson.alertId}`
    );
    assert.equal(forbiddenPoll.status, 403);

    // Register a second unrelated user and verify cross-owner reply is blocked
    const otherReg = await fetch(`${harness.baseUrl}/api/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'Stranger User',
        phone: '9999988888',
        password: 'pass1234',
      }),
    });
    const otherJson = (await otherReg.json()) as { token: string };
    const crossReply = await fetch(
      `${harness.baseUrl}/api/alerts/${alertJson.alertId}/reply`,
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${otherJson.token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ quickReplyCode: 'coming_2_min' }),
      }
    );
    assert.equal(crossReply.status, 403);

    // Owner replies via one-tap ownerReplyToken from notification
    const dispatched = harness.dispatchedReplies.find(
      (d) => d.alertId === alertJson.alertId
    );
    assert.ok(dispatched);

    const previewRes = await fetch(
      `${harness.baseUrl}/api/alerts/reply-preview?replyToken=${encodeURIComponent(
        dispatched.ownerReplyToken
      )}`
    );
    assert.equal(previewRes.status, 200);

    const replyRes = await fetch(
      `${harness.baseUrl}/api/alerts/${alertJson.alertId}/reply`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          quickReplyCode: 'coming_2_min',
          ownerReplyToken: dispatched.ownerReplyToken,
        }),
      }
    );
    assert.equal(replyRes.status, 200);

    // Scanner polls live reply status
    const liveStatusRes = await fetch(
      `${harness.baseUrl}/api/scan/${vehicle.qrToken}/alerts/${
        alertJson.alertId
      }?viewToken=${encodeURIComponent(alertJson.scannerViewToken)}`
    );
    assert.equal(liveStatusRes.status, 200);
    const liveStatus = (await liveStatusRes.json()) as {
      status: string;
      ownerReplyText: string | null;
    };
    assert.equal(liveStatus.status, 'replied');
    assert.equal(liveStatus.ownerReplyText, 'Coming in 2 minutes!');

    // Rate limit enforcement after 3 alerts within window
    await fetch(`${harness.baseUrl}/api/scan/${vehicle.qrToken}/alert`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ reasonCode: 'lights_on' }),
    });
    await fetch(`${harness.baseUrl}/api/scan/${vehicle.qrToken}/alert`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ reasonCode: 'other', message: 'Check tyre' }),
    });
    const fourthAlert = await fetch(
      `${harness.baseUrl}/api/scan/${vehicle.qrToken}/alert`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ reasonCode: 'blocking_exit' }),
      }
    );
    assert.equal(fourthAlert.status, 429);
    assert.ok(fourthAlert.headers.get('retry-after'));

    // Regenerate QR -> old token returns 404, QR endpoint returns SVG + DataURL
    const regenRes = await fetch(
      `${harness.baseUrl}/api/vehicles/${vehicle.id}/regenerate-qr`,
      {
        method: 'POST',
        headers: { Authorization: `Bearer ${ownerToken}` },
      }
    );
    assert.equal(regenRes.status, 200);
    const regenJson = (await regenRes.json()) as { vehicle: { qrToken: string } };
    assert.notEqual(regenJson.vehicle.qrToken, vehicle.qrToken);

    const oldScan = await fetch(`${harness.baseUrl}/api/scan/${vehicle.qrToken}`);
    assert.equal(oldScan.status, 404);

    const qrRes = await fetch(
      `${harness.baseUrl}/api/vehicles/${vehicle.id}/qr?origin=http://localhost:5173`,
      { headers: { Authorization: `Bearer ${ownerToken}` } }
    );
    assert.equal(qrRes.status, 200);
    const qrJson = (await qrRes.json()) as {
      scanUrl: string;
      qrSvg: string;
      qrDataUrl: string;
    };
    assert.equal(qrJson.scanUrl, `http://localhost:5173/v/${regenJson.vehicle.qrToken}`);
    assert.ok(qrJson.qrSvg.includes('<svg'));
    assert.ok(qrJson.qrDataUrl.startsWith('data:image/png;base64,'));
  });

  it('links Telegram chat via link-code webhook without exposing it publicly', async () => {
    const loginRes = await fetch(`${harness.baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ phone: '9876543210', password: 'pin9876' }),
    });
    const { token } = (await loginRes.json()) as { token: string };

    const codeRes = await fetch(`${harness.baseUrl}/api/auth/telegram/link-code`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}` },
    });
    assert.equal(codeRes.status, 200);
    const codeJson = (await codeRes.json()) as { linkCode: string; deepLinkUrl: string | null };
    assert.ok(codeJson.linkCode.startsWith('LINK-'));
    assert.ok(codeJson.deepLinkUrl?.includes(codeJson.linkCode));

    const hookRes = await fetch(`${harness.baseUrl}/api/integrations/telegram/webhook`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        message: {
          text: `/start ${codeJson.linkCode}`,
          chat: { id: 5544332211 },
        },
      }),
    });
    assert.equal(hookRes.status, 200);

    const meRes = await fetch(`${harness.baseUrl}/api/auth/me`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    const meJson = (await meRes.json()) as { user: { telegramLinked: boolean } };
    assert.equal(meJson.user.telegramLinked, true);
  });

  it('rejects duplicate emails and does not burn alert quota on invalid payloads', async () => {
    const dupRes = await fetch(`${harness.baseUrl}/api/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'Duplicate Email User',
        phone: '9123456780',
        password: 'pass1234',
        email: 'RAHUL.PRIVATE@example.com',
      }),
    });
    assert.equal(dupRes.status, 409);
    const dupJson = (await dupRes.json()) as { error: { code: string } };
    assert.equal(dupJson.error.code, 'EMAIL_ALREADY_EXISTS');

    const loginRes = await fetch(`${harness.baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ phone: '9876543210', password: 'pin9876' }),
    });
    const { token } = (await loginRes.json()) as { token: string };
    const listRes = await fetch(`${harness.baseUrl}/api/vehicles`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    const listJson = (await listRes.json()) as { vehicles: Array<{ qrToken: string }> };
    const { qrToken } = listJson.vehicles[0]!;

    // Malformed payloads must be rejected before consuming the 3-alert quota.
    for (let attempt = 0; attempt < 4; attempt += 1) {
      const badRes = await fetch(`${harness.baseUrl}/api/scan/${qrToken}/alert`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ reasonCode: 'not-a-real-reason' }),
      });
      assert.equal(badRes.status, 400);
    }

    const okRes = await fetch(`${harness.baseUrl}/api/scan/${qrToken}/alert`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ reasonCode: 'lights_on' }),
    });
    assert.equal(okRes.status, 201);
  });
});
