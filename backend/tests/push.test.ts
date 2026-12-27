import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import sharp from 'sharp';
import * as webpush from 'web-push';
import { createApp, type AppInstance } from '../src/app.js';
import type { AlertRow, PushSubscriptionRow, UserRow, VehicleRow } from '../src/db.js';
import { defaultNotificationDispatcher } from '../src/services/notifications.js';
import {
  pushTransport,
  sendPushToUser,
  TEST_PUSH_PAYLOAD,
} from '../src/services/push.js';

interface RawResponse {
  status: number;
  text: string;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  json: any;
}

async function requestJson(
  url: string,
  init: RequestInit & { token?: string } = {}
): Promise<RawResponse> {
  const headers = new Headers(init.headers);
  if (init.token) headers.set('Authorization', `Bearer ${init.token}`);
  if (init.body && !(init.body instanceof FormData) && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }
  const res = await fetch(url, { ...init, headers });
  const text = await res.text();
  let json: unknown = null;
  if (text) {
    try {
      json = JSON.parse(text);
    } catch {
      json = null;
    }
  }
  return { status: res.status, text, json };
}

interface TestHarness {
  instance: AppInstance;
  baseUrl: string;
  tempDir: string;
  close: () => Promise<void>;
}

async function createHarness(
  vapidKeys: { publicKey: string; privateKey: string } | null
): Promise<TestHarness> {
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'parkping-push-test-'));
  const instance = createApp({
    configOverrides: {
      dbPath: path.join(tempDir, 'test.sqlite'),
      uploadDir: path.join(tempDir, 'uploads'),
      sessionSecret: 'push-test-secret-key-for-automated-suite-only',
      frontendOrigin: 'http://localhost:5173',
      telegramBotUsername: 'ParkPingTestBot',
      telegramBotToken: null,
      telegramWebhookSecret: null,
      smtpHost: null,
      vapidPublicKey: vapidKeys?.publicKey ?? null,
      vapidPrivateKey: vapidKeys?.privateKey ?? null,
      vapidSubject: 'mailto:alerts@parkping.local',
      scanAlertLimitPerWindow: 10,
      scanAlertWindowMs: 60_000,
    },
    // API-level tests must never hit real Telegram/SMTP/push networks.
    notificationDispatcher: async () => ['in_app'],
  });

  const server = instance.app.listen(0, '127.0.0.1');
  await new Promise<void>((resolve) => server.once('listening', () => resolve()));
  const address = server.address() as AddressInfo;

  return {
    instance,
    baseUrl: `http://127.0.0.1:${address.port}`,
    tempDir,
    close: async () => {
      await new Promise<void>((resolve, reject) =>
        server.close((err) => (err ? reject(err) : resolve()))
      );
      await instance.close();
      await fs.rm(tempDir, { recursive: true, force: true });
    },
  };
}

interface MockCall {
  subscription: { endpoint: string; keys: { p256dh: string; auth: string } };
  payload: string;
  options?: Record<string, unknown>;
}

interface MockSendResult {
  statusCode: number;
  body: string;
  headers: Record<string, string>;
}

/** Temporarily replaces web-push's network call so tests never leave the machine. */
async function withMockedSend<T>(
  impl: (call: MockCall) => Promise<MockSendResult>,
  fn: (calls: MockCall[]) => Promise<T>
): Promise<T> {
  const original = pushTransport.sendNotification;
  const calls: MockCall[] = [];
  pushTransport.sendNotification = (async (
    subscription: MockCall['subscription'],
    payload: string | Buffer | null,
    options?: Record<string, unknown>
  ): Promise<MockSendResult> => {
    const call: MockCall = {
      subscription: {
        endpoint: subscription.endpoint,
        keys: { p256dh: subscription.keys.p256dh, auth: subscription.keys.auth },
      },
      payload: Buffer.isBuffer(payload) ? payload.toString('utf8') : String(payload ?? ''),
      options,
    };
    calls.push(call);
    return impl(call);
  }) as unknown as typeof original;
  try {
    return await fn(calls);
  } finally {
    pushTransport.sendNotification = original;
  }
}

function fakeKeys(secret: string): { p256dh: string; auth: string } {
  return {
    p256dh: `${secret}_P256DH_KEY_MATERIAL_0123456789abcdef`,
    auth: `${secret}_AUTH_SECRET_0123456789`,
  };
}

/** Builds a multipart scan alert payload with a real sanitizable JPEG proof. */
async function createProofAlertForm(fields: Record<string, string>): Promise<FormData> {
  const jpeg = await sharp({
    create: {
      width: 320,
      height: 240,
      channels: 3,
      background: { r: 120, g: 140, b: 160 },
    },
  })
    .jpeg({ quality: 80 })
    .toBuffer();
  const form = new FormData();
  for (const [key, value] of Object.entries(fields)) {
    form.set(key, value);
  }
  form.set('proof', new Blob([new Uint8Array(jpeg)], { type: 'image/jpeg' }), 'live-proof.jpg');
  return form;
}

describe('ParkPing Web Push', () => {
  const vapidKeys = webpush.generateVAPIDKeys();
  let harness: TestHarness;

  let ownerId = '';
  let ownerToken = '';
  let vehicleQrToken = '';
  let vehicleId = '';

  before(async () => {
    harness = await createHarness(vapidKeys);
  });

  after(async () => {
    await harness.close();
  });

  it('handles public key, subscription CRUD, preferences, and keeps push data & PII off public scans', async () => {
    // Public VAPID key endpoint.
    const keyRes = await requestJson(`${harness.baseUrl}/api/auth/push/public-key`);
    assert.equal(keyRes.status, 200);
    assert.deepEqual(keyRes.json, { configured: true, publicKey: vapidKeys.publicKey });

    // Register owner.
    const registerRes = await requestJson(`${harness.baseUrl}/api/auth/register`, {
      method: 'POST',
      body: JSON.stringify({
        name: 'Push Owner',
        phone: '9811100001',
        password: 'pin1234',
        email: 'push.owner@example.com',
      }),
    });
    assert.equal(registerRes.status, 201);
    assert.equal(registerRes.json.user.notifyPush, true);
    ownerId = registerRes.json.user.id;
    ownerToken = registerRes.json.token;

    // Subscribe requires authentication and a valid payload.
    const deviceA = {
      endpoint: 'https://push.example.test/send/device-a',
      keys: fakeKeys('DEVICE_A'),
    };
    const unauth = await requestJson(`${harness.baseUrl}/api/auth/push/subscribe`, {
      method: 'POST',
      body: JSON.stringify(deviceA),
    });
    assert.equal(unauth.status, 401);

    const invalid = await requestJson(`${harness.baseUrl}/api/auth/push/subscribe`, {
      method: 'POST',
      token: ownerToken,
      body: JSON.stringify({ endpoint: 'not-a-url', keys: { p256dh: 'x', auth: 'y' } }),
    });
    assert.equal(invalid.status, 400);
    assert.equal(invalid.json.error.code, 'VALIDATION_ERROR');

    // Save device A; response must never echo endpoint or keys back.
    const subA = await requestJson(`${harness.baseUrl}/api/auth/push/subscribe`, {
      method: 'POST',
      token: ownerToken,
      body: JSON.stringify(deviceA),
    });
    assert.equal(subA.status, 201);
    assert.equal(subA.json.ok, true);
    for (const secret of [deviceA.endpoint, deviceA.keys.p256dh, deviceA.keys.auth]) {
      assert.equal(subA.text.includes(secret), false);
    }

    // Re-subscribing the same endpoint upserts (rotates keys) instead of duplicating.
    const rotatedA = {
      endpoint: deviceA.endpoint,
      keys: fakeKeys('DEVICE_A_ROTATED'),
    };
    const resubA = await requestJson(`${harness.baseUrl}/api/auth/push/subscribe`, {
      method: 'POST',
      token: ownerToken,
      body: JSON.stringify(rotatedA),
    });
    assert.equal(resubA.status, 201);
    const rowsAfterUpsert = await harness.instance.db.all<PushSubscriptionRow>(
      'SELECT * FROM push_subscriptions WHERE user_id = ?',
      ownerId
    );
    assert.equal(rowsAfterUpsert.length, 1);
    assert.equal(rowsAfterUpsert[0]!.p256dh, rotatedA.keys.p256dh);
    assert.equal(rowsAfterUpsert[0]!.auth, rotatedA.keys.auth);

    // Second device.
    const deviceB = {
      endpoint: 'https://push.example.test/send/device-b',
      keys: fakeKeys('DEVICE_B'),
    };
    const subB = await requestJson(`${harness.baseUrl}/api/auth/push/subscribe`, {
      method: 'POST',
      token: ownerToken,
      body: JSON.stringify(deviceB),
    });
    assert.equal(subB.status, 201);

    // Another owner cannot delete this owner's subscriptions.
    const registerOther = await requestJson(`${harness.baseUrl}/api/auth/register`, {
      method: 'POST',
      body: JSON.stringify({
        name: 'Other Owner',
        phone: '9811100002',
        password: 'pin1234',
      }),
    });
    assert.equal(registerOther.status, 201);
    const otherToken = registerOther.json.token as string;

    const foreignDelete = await requestJson(`${harness.baseUrl}/api/auth/push/subscribe`, {
      method: 'DELETE',
      token: otherToken,
      body: JSON.stringify({ endpoint: deviceA.endpoint }),
    });
    assert.equal(foreignDelete.status, 200);
    assert.equal(foreignDelete.json.removed, 0);

    const foreignDeleteAll = await requestJson(`${harness.baseUrl}/api/auth/push/subscribe`, {
      method: 'DELETE',
      token: otherToken,
    });
    assert.equal(foreignDeleteAll.status, 200);
    assert.equal(foreignDeleteAll.json.removed, 0);

    const countStillTwo = await harness.instance.db.all<{ id: string }>(
      'SELECT id FROM push_subscriptions WHERE user_id = ?',
      ownerId
    );
    assert.equal(countStillTwo.length, 2);

    // Delete one device by endpoint in the body.
    const deleteA = await requestJson(`${harness.baseUrl}/api/auth/push/subscribe`, {
      method: 'DELETE',
      token: ownerToken,
      body: JSON.stringify({ endpoint: deviceA.endpoint }),
    });
    assert.equal(deleteA.status, 200);
    assert.equal(deleteA.json.removed, 1);
    const remaining = await harness.instance.db.all<PushSubscriptionRow>(
      'SELECT * FROM push_subscriptions WHERE user_id = ?',
      ownerId
    );
    assert.equal(remaining.length, 1);
    assert.equal(remaining[0]!.endpoint, deviceB.endpoint);

    // Delete the remaining device via ?endpoint= query.
    const deleteB = await requestJson(
      `${harness.baseUrl}/api/auth/push/subscribe?endpoint=${encodeURIComponent(deviceB.endpoint)}`,
      { method: 'DELETE', token: ownerToken }
    );
    assert.equal(deleteB.status, 200);
    assert.equal(deleteB.json.removed, 1);
    const noneLeft = await harness.instance.db.all<{ id: string }>(
      'SELECT id FROM push_subscriptions WHERE user_id = ?',
      ownerId
    );
    assert.equal(noneLeft.length, 0);

    // Test alert with no saved devices gives a clear, network-free error.
    const testNoDevices = await requestJson(`${harness.baseUrl}/api/auth/push/test`, {
      method: 'POST',
      token: ownerToken,
    });
    assert.equal(testNoDevices.status, 400);
    assert.equal(testNoDevices.json.error.code, 'NO_PUSH_SUBSCRIPTIONS');

    // Preferences toggle persists notifyPush and exposes it on the profile.
    const prefOff = await requestJson(`${harness.baseUrl}/api/auth/preferences`, {
      method: 'PATCH',
      token: ownerToken,
      body: JSON.stringify({ notifyPush: false }),
    });
    assert.equal(prefOff.status, 200);
    assert.equal(prefOff.json.user.notifyPush, false);
    const dbPrefOff = await harness.instance.db.get<{ notify_push: number }>(
      'SELECT notify_push FROM users WHERE id = ?',
      ownerId
    );
    assert.equal(dbPrefOff?.notify_push, 0);

    const meOff = await requestJson(`${harness.baseUrl}/api/auth/me`, { token: ownerToken });
    assert.equal(meOff.status, 200);
    assert.equal(meOff.json.user.notifyPush, false);

    const prefOn = await requestJson(`${harness.baseUrl}/api/auth/preferences`, {
      method: 'PATCH',
      token: ownerToken,
      body: JSON.stringify({ notifyPush: true }),
    });
    assert.equal(prefOn.status, 200);
    assert.equal(prefOn.json.user.notifyPush, true);

    // Save a subscription containing distinctive secrets and ensure no public
    // endpoint or owner profile response leaks it.
    const secretEndpoint = 'https://push.example.test/send/SUPER_SECRET_ENDPOINT_TOKEN';
    const secretKeys = {
      p256dh: 'SENSITIVE_P256DH_KEY_MATERIAL_0123456789abcdef',
      auth: 'SENSITIVE_AUTH_SECRET_0123456789',
    };
    const subSecret = await requestJson(`${harness.baseUrl}/api/auth/push/subscribe`, {
      method: 'POST',
      token: ownerToken,
      body: JSON.stringify({ endpoint: secretEndpoint, keys: secretKeys }),
    });
    assert.equal(subSecret.status, 201);

    const pushSecrets = [
      secretEndpoint,
      'SUPER_SECRET_ENDPOINT_TOKEN',
      secretKeys.p256dh,
      secretKeys.auth,
    ];
    const ownerPii = ['9811100001', '+919811100001', 'push.owner@example.com', 'Push Owner', ownerId];

    const meOn = await requestJson(`${harness.baseUrl}/api/auth/me`, { token: ownerToken });
    assert.equal(meOn.status, 200);
    for (const secret of pushSecrets) {
      assert.equal(meOn.text.includes(secret), false, `profile leaked ${secret}`);
    }
    // The owner's own profile still includes their private contact details...
    assert.equal(meOn.json.user.phone, '+919811100001');
    assert.equal(meOn.json.user.email, 'push.owner@example.com');

    // Create a vehicle for the public scan flow.
    const vehicleForm = new FormData();
    vehicleForm.set('plateNumber', 'DL01AB1234');
    vehicleForm.set('vehicleType', 'car');
    vehicleForm.set('vehicleLabel', 'White Swift');
    const vehicleRes = await requestJson(`${harness.baseUrl}/api/vehicles`, {
      method: 'POST',
      token: ownerToken,
      body: vehicleForm,
    });
    assert.equal(vehicleRes.status, 201);
    vehicleId = vehicleRes.json.vehicle.id;
    vehicleQrToken = vehicleRes.json.vehicle.qrToken;

    // Public scan endpoint: zero owner PII AND zero push secrets.
    const scanRes = await requestJson(`${harness.baseUrl}/api/scan/${vehicleQrToken}`);
    assert.equal(scanRes.status, 200);
    for (const secret of [...ownerPii, ...pushSecrets]) {
      assert.equal(scanRes.text.includes(secret), false, `public scan leaked ${secret}`);
    }

    // Anonymous alert endpoint: response includes push as a channel label only,
    // and never leaks owner PII or push subscription secrets.
    const alertRes = await requestJson(`${harness.baseUrl}/api/scan/${vehicleQrToken}/alert`, {
      method: 'POST',
      headers: { 'User-Agent': 'PushTest-Scanner-1' },
      body: await createProofAlertForm({
        reasonCode: 'blocking_exit',
        message: 'Please move the car',
      }),
    });
    assert.equal(alertRes.status, 201);
    assert.ok(alertRes.json.deliveryChannels.includes('in_app'));
    assert.ok(alertRes.json.deliveryChannels.includes('push'));
    for (const secret of [...ownerPii, ...pushSecrets]) {
      assert.equal(alertRes.text.includes(secret), false, `alert response leaked ${secret}`);
    }

    // Public alert status polling endpoint: zero PII and zero push secrets.
    const statusRes = await requestJson(
      `${harness.baseUrl}/api/scan/${vehicleQrToken}/alerts/${alertRes.json.alertId}?viewToken=${encodeURIComponent(
        alertRes.json.scannerViewToken
      )}`
    );
    assert.equal(statusRes.status, 200);
    for (const secret of [...ownerPii, ...pushSecrets]) {
      assert.equal(statusRes.text.includes(secret), false, `alert status leaked ${secret}`);
    }

    // Clean up the secret subscription before the next test.
    const cleanup = await requestJson(`${harness.baseUrl}/api/auth/push/subscribe`, {
      method: 'DELETE',
      token: ownerToken,
    });
    assert.equal(cleanup.status, 200);
    assert.equal(cleanup.json.removed, 1);
  });

  it('auto-deletes expired subscriptions (404/410) and keeps transient failures', async () => {
    const specs = [
      { endpoint: 'https://push.example.test/send/ok', keys: fakeKeys('OK') },
      { endpoint: 'https://push.example.test/send/gone410', keys: fakeKeys('GONE410') },
      { endpoint: 'https://push.example.test/send/gone404', keys: fakeKeys('GONE404') },
      { endpoint: 'https://push.example.test/send/error500', keys: fakeKeys('ERR500') },
    ];
    for (const spec of specs) {
      const res = await requestJson(`${harness.baseUrl}/api/auth/push/subscribe`, {
        method: 'POST',
        token: ownerToken,
        body: JSON.stringify(spec),
      });
      assert.equal(res.status, 201);
    }

    await withMockedSend(
      async (call) => {
        if (call.subscription.endpoint.endsWith('/ok')) {
          return { statusCode: 201, body: '', headers: {} };
        }
        if (call.subscription.endpoint.endsWith('/gone410')) {
          throw Object.assign(new Error('Gone'), { statusCode: 410 });
        }
        if (call.subscription.endpoint.endsWith('/gone404')) {
          throw Object.assign(new Error('Not found'), { statusCode: 404 });
        }
        throw Object.assign(new Error('Push service exploded'), { statusCode: 500 });
      },
      async (calls) => {
        const result = await sendPushToUser(
          harness.instance.db,
          harness.instance.config,
          ownerId,
          TEST_PUSH_PAYLOAD
        );
        assert.deepEqual(result, { sent: 1, failed: 1, removed: 2 });
        assert.equal(calls.length, 4);

        const okCall = calls.find((c) => c.subscription.endpoint.endsWith('/ok'))!;
        assert.deepEqual(JSON.parse(okCall.payload), TEST_PUSH_PAYLOAD);
        const options = okCall.options as {
          TTL: number;
          urgency: string;
          timeout: number;
          vapidDetails: { subject: string; publicKey: string; privateKey: string };
        };
        assert.equal(options.TTL, 86_400);
        assert.equal(options.urgency, 'high');
        assert.equal(options.timeout, 5_000);
        assert.deepEqual(options.vapidDetails, {
          subject: 'mailto:alerts@parkping.local',
          publicKey: vapidKeys.publicKey,
          privateKey: vapidKeys.privateKey,
        });

        const rows = await harness.instance.db.all<PushSubscriptionRow>(
          'SELECT * FROM push_subscriptions WHERE user_id = ? ORDER BY endpoint ASC',
          ownerId
        );
        assert.deepEqual(
          rows.map((row) => row.endpoint),
          [
            'https://push.example.test/send/error500',
            'https://push.example.test/send/ok',
          ]
        );

        // Unconfigured VAPID keys: no network call, zeroed result.
        const unconfigured = await sendPushToUser(
          harness.instance.db,
          { ...harness.instance.config, vapidPublicKey: null, vapidPrivateKey: null },
          ownerId,
          TEST_PUSH_PAYLOAD
        );
        assert.deepEqual(unconfigured, { sent: 0, failed: 0, removed: 0 });
        assert.equal(calls.length, 4);
      }
    );

    // Remove remaining rows so the dispatcher test starts clean.
    await harness.instance.db.run('DELETE FROM push_subscriptions WHERE user_id = ?', ownerId);
  });

  it('dispatches push alongside in-app alerts and honours notifyPush', async () => {
    const subscribe = await requestJson(`${harness.baseUrl}/api/auth/push/subscribe`, {
      method: 'POST',
      token: ownerToken,
      body: JSON.stringify({
        endpoint: 'https://push.example.test/send/dispatch-ok',
        keys: fakeKeys('DISPATCH'),
      }),
    });
    assert.equal(subscribe.status, 201);

    const alertRes = await requestJson(`${harness.baseUrl}/api/scan/${vehicleQrToken}/alert`, {
      method: 'POST',
      headers: { 'User-Agent': 'PushTest-Scanner-3' },
      body: await createProofAlertForm({
        reasonCode: 'lights_on',
        message: 'Lights are still on',
        scannerHint: 'Near the gate',
      }),
    });
    assert.equal(alertRes.status, 201);

    const alert = await harness.instance.db.get<AlertRow>(
      'SELECT * FROM alerts WHERE id = ?',
      alertRes.json.alertId
    );
    const vehicle = await harness.instance.db.get<VehicleRow>(
      'SELECT * FROM vehicles WHERE id = ?',
      vehicleId
    );
    let owner = await harness.instance.db.get<UserRow>(
      'SELECT * FROM users WHERE id = ?',
      ownerId
    );
    assert.ok(alert && vehicle && owner);
    assert.equal(owner.notify_push, 1);

    await withMockedSend(
      async () => ({ statusCode: 201, body: '', headers: {} }),
      async (calls) => {
        const channels = await defaultNotificationDispatcher({
          db: harness.instance.db,
          config: harness.instance.config,
          owner: owner!,
          vehicle: vehicle!,
          alert: alert!,
        });
        assert.deepEqual(channels, ['in_app', 'push']);
        assert.equal(calls.length, 1);

        const payload = JSON.parse(calls[0]!.payload) as {
          title: string;
          body: string;
          url: string;
          tag: string;
        };
        assert.ok(payload.title.includes(vehicle!.vehicle_label));
        assert.ok(payload.body.includes('Vehicle headlights or cabin lights are on'));
        assert.ok(payload.body.includes(vehicle!.public_tag));
        assert.ok(payload.body.includes('Lights are still on'));
        assert.ok(payload.body.includes('Near the gate'));
        assert.ok(payload.body.includes('Live Camera Verified'));
        assert.equal(
          payload.url,
          `/reply?alertId=${encodeURIComponent(alert!.id)}&token=${encodeURIComponent(
            alert!.owner_reply_token
          )}`
        );
        assert.equal(payload.tag, `parkping-alert-${alert!.id}`);

        // notify_push = 0 disables push dispatch entirely.
        await harness.instance.db.run(
          'UPDATE users SET notify_push = 0 WHERE id = ?',
          ownerId
        );
        owner = await harness.instance.db.get<UserRow>(
          'SELECT * FROM users WHERE id = ?',
          ownerId
        );
        const mutedChannels = await defaultNotificationDispatcher({
          db: harness.instance.db,
          config: harness.instance.config,
          owner: owner!,
          vehicle: vehicle!,
          alert: alert!,
        });
        assert.deepEqual(mutedChannels, ['in_app']);
        assert.equal(calls.length, 1);
      }
    );

    await harness.instance.db.run('UPDATE users SET notify_push = 1 WHERE id = ?', ownerId);
    await harness.instance.db.run('DELETE FROM push_subscriptions WHERE user_id = ?', ownerId);
  });

  it('reports unconfigured push clearly and never sends without VAPID keys', async () => {
    const localHarness = await createHarness(null);
    try {
      const keyRes = await requestJson(`${localHarness.baseUrl}/api/auth/push/public-key`);
      assert.equal(keyRes.status, 200);
      assert.deepEqual(keyRes.json, { configured: false, publicKey: null });

      const registerRes = await requestJson(`${localHarness.baseUrl}/api/auth/register`, {
        method: 'POST',
        body: JSON.stringify({
          name: 'No Push Keys',
          phone: '9811100009',
          password: 'pin1234',
        }),
      });
      assert.equal(registerRes.status, 201);
      const token = registerRes.json.token as string;
      const userId = registerRes.json.user.id as string;

      const testRes = await requestJson(`${localHarness.baseUrl}/api/auth/push/test`, {
        method: 'POST',
        token,
      });
      assert.equal(testRes.status, 503);
      assert.equal(testRes.json.error.code, 'PUSH_NOT_CONFIGURED');

      // Even a saved subscription is never contacted while VAPID keys are absent.
      const subscribe = await requestJson(`${localHarness.baseUrl}/api/auth/push/subscribe`, {
        method: 'POST',
        token,
        body: JSON.stringify({
          endpoint: 'https://push.example.test/send/unconfigured',
          keys: fakeKeys('UNCONFIGURED'),
        }),
      });
      assert.equal(subscribe.status, 201);

      await withMockedSend(
        async () => {
          throw new Error('sendNotification must not be called without VAPID keys');
        },
        async (calls) => {
          const result = await sendPushToUser(
            localHarness.instance.db,
            localHarness.instance.config,
            userId,
            TEST_PUSH_PAYLOAD
          );
          assert.deepEqual(result, { sent: 0, failed: 0, removed: 0 });
          assert.equal(calls.length, 0);
        }
      );
    } finally {
      await localHarness.close();
    }
  });
});
