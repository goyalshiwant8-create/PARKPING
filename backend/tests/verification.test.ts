import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import sharp from 'sharp';
import { createApp, type AppInstance } from '../src/app.js';
import {
  PROOF_TTL_MS,
  type AlertRow,
  type BlockedScannerRow,
  type VehicleRow,
} from '../src/db.js';
import { getVerificationBadge } from '../src/services/notifications.js';
import { MAX_PROOF_BYTES } from '../src/utils/image.js';

interface TestHarness {
  instance: AppInstance;
  baseUrl: string;
  tempDir: string;
  dispatchedAlertIds: string[];
  close: () => Promise<void>;
}

async function createHarness(): Promise<TestHarness> {
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'parkping-verify-test-'));
  const dispatchedAlertIds: string[] = [];
  const instance = createApp({
    configOverrides: {
      dbPath: path.join(tempDir, 'test.sqlite'),
      uploadDir: path.join(tempDir, 'uploads'),
      sessionSecret: 'verification-test-secret-key-only',
      frontendOrigin: 'http://localhost:5173',
      telegramBotUsername: 'ParkPingTestBot',
      telegramBotToken: null,
      telegramWebhookSecret: null,
      smtpHost: null,
      vapidPublicKey: null,
      vapidPrivateKey: null,
      scanAlertLimitPerWindow: 50,
      scanAlertWindowMs: 60_000,
    },
    notificationDispatcher: async ({ alert }) => {
      dispatchedAlertIds.push(alert.id);
      return ['in_app'];
    },
  });

  const server = instance.app.listen(0, '127.0.0.1');
  await new Promise<void>((resolve) => server.once('listening', () => resolve()));
  const address = server.address() as AddressInfo;

  return {
    instance,
    baseUrl: `http://127.0.0.1:${address.port}`,
    tempDir,
    dispatchedAlertIds,
    close: async () => {
      await new Promise<void>((resolve, reject) =>
        server.close((err) => (err ? reject(err) : resolve()))
      );
      await instance.close();
      await fs.rm(tempDir, { recursive: true, force: true });
    },
  };
}

async function withHarness(fn: (harness: TestHarness) => Promise<void>): Promise<void> {
  const harness = await createHarness();
  try {
    await fn(harness);
  } finally {
    await harness.close();
  }
}

interface RegisteredUser {
  token: string;
  userId: string;
  phone: string;
}

async function register(
  harness: TestHarness,
  phone: string,
  name = 'Verification Owner'
): Promise<RegisteredUser> {
  const res = await fetch(`${harness.baseUrl}/api/auth/register`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      name,
      phone,
      password: 'pin1234',
      email: `verify-${phone}@example.com`,
    }),
  });
  assert.equal(res.status, 201);
  const json = (await res.json()) as { token: string; user: { id: string } };
  return { token: json.token, userId: json.user.id, phone };
}

async function createVehicle(
  harness: TestHarness,
  token: string,
  plateNumber = 'DL01AB1234',
  vehicleLabel = 'White Swift'
): Promise<{ id: string; qrToken: string }> {
  const form = new FormData();
  form.set('plateNumber', plateNumber);
  form.set('vehicleType', 'car');
  form.set('vehicleLabel', vehicleLabel);
  const res = await fetch(`${harness.baseUrl}/api/vehicles`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}` },
    body: form,
  });
  assert.equal(res.status, 201);
  const json = (await res.json()) as { vehicle: { id: string; qrToken: string } };
  return { id: json.vehicle.id, qrToken: json.vehicle.qrToken };
}

async function saveSpot(
  harness: TestHarness,
  token: string,
  vehicleId: string,
  lat: number,
  lng: number,
  note: string | null = null
): Promise<Response> {
  return fetch(`${harness.baseUrl}/api/vehicles/${vehicleId}/parking-spot`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ lat, lng, note }),
  });
}

interface ExifPhoto {
  buffer: Buffer;
  markers: string[];
}

/** Builds a real 1600x1200 JPEG with embedded camera metadata that must be stripped. */
async function makeExifJpeg(secretTag: string): Promise<ExifPhoto> {
  const buffer = await sharp({
    create: {
      width: 1600,
      height: 1200,
      channels: 3,
      background: { r: 170, g: 130, b: 90 },
    },
  })
    .jpeg({ quality: 92 })
    .withExif({
      IFD0: {
        Make: `Make-${secretTag}`,
        Model: `Model-${secretTag}`,
        Copyright: `Copyright-${secretTag}`,
      },
    })
    .toBuffer();
  return {
    buffer,
    markers: [
      `Make-${secretTag}`,
      `Model-${secretTag}`,
      `Copyright-${secretTag}`,
      secretTag,
    ],
  };
}

function buildAlertForm(
  fields: Record<string, string>,
  proof?: { buffer: Buffer; filename?: string; type?: string }
): FormData {
  const form = new FormData();
  for (const [key, value] of Object.entries(fields)) {
    form.set(key, value);
  }
  if (proof) {
    form.set(
      'proof',
      new Blob([new Uint8Array(proof.buffer)], { type: proof.type ?? 'image/jpeg' }),
      proof.filename ?? 'proof.jpg'
    );
  }
  return form;
}

interface AlertResponse {
  res: Response;
  text: string;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  json: any;
}

async function postAlert(
  baseUrl: string,
  qrToken: string,
  options: {
    ua?: string;
    json?: Record<string, unknown>;
    form?: FormData;
  }
): Promise<AlertResponse> {
  const headers: Record<string, string> = {};
  if (options.ua) headers['User-Agent'] = options.ua;
  if (options.json) headers['Content-Type'] = 'application/json';
  const res = await fetch(`${baseUrl}/api/scan/${qrToken}/alert`, {
    method: 'POST',
    headers,
    body: options.json ? JSON.stringify(options.json) : options.form,
  });
  const text = await res.text();
  let json: unknown = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = null;
  }
  return { res, text, json };
}

async function countAlerts(harness: TestHarness, vehicleId: string): Promise<number> {
  const row = await harness.instance.db.get<{ count: number }>(
    'SELECT COUNT(*) AS count FROM alerts WHERE vehicle_id = ?',
    vehicleId
  );
  return Number(row?.count ?? 0);
}

async function fetchOwnerAlerts(
  harness: TestHarness,
  token: string
): Promise<{ res: Response; text: string; alerts: Array<Record<string, unknown>> }> {
  const res = await fetch(`${harness.baseUrl}/api/alerts`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  const text = await res.text();
  const json = JSON.parse(text) as { alerts: Array<Record<string, unknown>> };
  return { res, text, alerts: json.alerts };
}

describe('ParkPing 2-Tier Anti-Fake Verification', () => {
  it('stores parking spots only for the authenticated owner and validates coordinates', async () => {
    await withHarness(async (harness) => {
      const owner = await register(harness, '9811100101');
      const stranger = await register(harness, '9811100102', 'Stranger User');
      const vehicle = await createVehicle(harness, owner.token);
      const spotUrl = `${harness.baseUrl}/api/vehicles/${vehicle.id}/parking-spot`;

      const beforeScan = await fetch(`${harness.baseUrl}/api/scan/${vehicle.qrToken}`);
      assert.equal(beforeScan.status, 200);
      const beforeScanJson = (await beforeScan.json()) as { requiresLocationMatch: boolean };
      assert.equal(beforeScanJson.requiresLocationMatch, false);

      // Authentication required.
      const unauth = await fetch(spotUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ lat: 12.9716, lng: 77.5946 }),
      });
      assert.equal(unauth.status, 401);

      // Invalid coordinates/note rejected.
      for (const badBody of [
        { lat: 91, lng: 77.5946 },
        { lat: 12.9716, lng: -181 },
        { lat: '12.97', lng: 77.59 },
        { lat: 12.9716, lng: 77.5946, note: 'x'.repeat(121) },
      ]) {
        const bad = await fetch(spotUrl, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${owner.token}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify(badBody),
        });
        assert.equal(bad.status, 400, `expected 400 for ${JSON.stringify(badBody)}`);
        const badJson = (await bad.json()) as { error: { code: string } };
        assert.equal(badJson.error.code, 'VALIDATION_ERROR');
      }

      // Stranger cannot set or clear another owner's spot.
      const foreignSet = await fetch(spotUrl, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${stranger.token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ lat: 1, lng: 2 }),
      });
      assert.equal(foreignSet.status, 404);
      const foreignClear = await fetch(spotUrl, {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${stranger.token}` },
      });
      assert.equal(foreignClear.status, 404);

      const lat = 12.9716;
      const lng = 77.5946;
      const note = 'Basement B2, Pillar 14';
      const save = await fetch(spotUrl, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${owner.token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ lat, lng, note: `  ${note}  ` }),
      });
      assert.equal(save.status, 200);
      const savedJson = (await save.json()) as {
        vehicle: {
          parkingSpot: {
            lat: number;
            lng: number;
            note: string | null;
            savedAt: string;
          } | null;
        };
      };
      assert.ok(savedJson.vehicle.parkingSpot);
      assert.equal(savedJson.vehicle.parkingSpot.lat, lat);
      assert.equal(savedJson.vehicle.parkingSpot.lng, lng);
      assert.equal(savedJson.vehicle.parkingSpot.note, note);
      assert.ok(Number.isFinite(Date.parse(savedJson.vehicle.parkingSpot.savedAt)));

      const ownerList = await fetch(`${harness.baseUrl}/api/vehicles`, {
        headers: { Authorization: `Bearer ${owner.token}` },
      });
      const ownerListText = await ownerList.text();
      assert.equal(ownerList.status, 200);
      assert.ok(ownerListText.includes(note));

      // Public scan requires a location match but never leaks coordinates/note/column names.
      const scanRes = await fetch(`${harness.baseUrl}/api/scan/${vehicle.qrToken}`);
      const scanText = await scanRes.text();
      assert.equal(scanRes.status, 200);
      const scanJson = JSON.parse(scanText) as { requiresLocationMatch: boolean };
      assert.equal(scanJson.requiresLocationMatch, true);
      for (const secret of [
        String(lat),
        String(lng),
        note,
        'Basement',
        'parked_lat',
        'parked_lng',
        'parked_note',
        'parked_at',
        'parkingSpot',
      ]) {
        assert.equal(scanText.includes(secret), false, `public scan leaked ${secret}`);
      }

      // Clearing removes all four columns and turns the requirement off.
      const cleared = await fetch(spotUrl, {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${owner.token}` },
      });
      assert.equal(cleared.status, 200);
      const clearedJson = (await cleared.json()) as {
        vehicle: { parkingSpot: unknown };
      };
      assert.equal(clearedJson.vehicle.parkingSpot, null);
      const row = await harness.instance.db.get<VehicleRow>(
        'SELECT * FROM vehicles WHERE id = ?',
        vehicle.id
      );
      assert.ok(row);
      assert.equal(row.parked_lat, null);
      assert.equal(row.parked_lng, null);
      assert.equal(row.parked_note, null);
      assert.equal(row.parked_at, null);

      const afterScan = await fetch(`${harness.baseUrl}/api/scan/${vehicle.qrToken}`);
      assert.equal(
        ((await afterScan.json()) as { requiresLocationMatch: boolean }).requiresLocationMatch,
        false
      );
    });
  });

  it('verifies nearby GPS, rejects far scanners generically, and accepts far scanners only with live proof', async () => {
    await withHarness(async (harness) => {
      const owner = await register(harness, '9811100201');
      const vehicle = await createVehicle(harness, owner.token);
      const spotLat = 12.9716;
      const spotLng = 77.5946;
      const note = 'Private Spot Note';
      assert.equal((await saveSpot(harness, owner.token, vehicle.id, spotLat, spotLng, note)).status, 200);

      // ~66m away -> GPS verified.
      const near = { scannerLat: spotLat + 0.0004, scannerLng: spotLng + 0.0005 };
      const ok = await postAlert(harness.baseUrl, vehicle.qrToken, {
        ua: 'VerifyScanner-Near',
        json: {
          reasonCode: 'blocking_exit',
          message: 'Blocking exit',
          scannerHint: 'Near gate',
          ...near,
        },
      });
      assert.equal(ok.res.status, 201);
      for (const secret of [
        'gps_verified',
        'distance',
        'scanner_hash',
        note,
        String(spotLat),
        String(spotLng),
        String(near.scannerLat),
        String(near.scannerLng),
      ]) {
        assert.equal(ok.text.includes(secret), false, `alert response leaked ${secret}`);
      }

      const alertRow = await harness.instance.db.get<AlertRow>(
        'SELECT * FROM alerts WHERE id = ?',
        ok.json.alertId
      );
      assert.ok(alertRow);
      assert.equal(alertRow.verification_type, 'gps_verified');
      assert.ok(
        alertRow.distance_meters !== null &&
          alertRow.distance_meters >= 0 &&
          alertRow.distance_meters <= 200
      );
      assert.equal(alertRow.proof_data_url, null);
      assert.equal(alertRow.proof_expires_at, null);
      assert.match(alertRow.scanner_hash ?? '', /^[0-9a-f]{64}$/);
      assert.equal(alertRow.scanner_hash?.includes('VerifyScanner-Near'), false);

      // Owner inbox exposes badge metadata but never base64 proof / raw scanner hash / spot.
      const inbox = await fetchOwnerAlerts(harness, owner.token);
      assert.equal(inbox.res.status, 200);
      for (const secret of [
        alertRow.scanner_hash!,
        'scanner_hash',
        'data:image',
        'base64',
        note,
      ]) {
        assert.equal(inbox.text.includes(secret), false, `owner inbox leaked ${secret}`);
      }
      const item = inbox.alerts.find((a) => a.id === ok.json.alertId);
      assert.ok(item);
      assert.equal(item.verificationType, 'gps_verified');
      assert.equal(item.distanceMeters, alertRow.distance_meters);
      assert.equal(item.hasProof, false);
      assert.equal(item.isScannerMuted, false);
      assert.equal('scannerHash' in item, false);

      // Public alert status never leaks verification internals.
      const statusRes = await fetch(
        `${harness.baseUrl}/api/scan/${vehicle.qrToken}/alerts/${
          ok.json.alertId
        }?viewToken=${encodeURIComponent(ok.json.scannerViewToken)}`
      );
      const statusText = await statusRes.text();
      assert.equal(statusRes.status, 200);
      for (const secret of [
        'verification',
        'distance',
        'proof',
        'base64',
        'scanner_hash',
        alertRow.scanner_hash!,
        note,
        String(spotLat),
        String(spotLng),
      ]) {
        assert.equal(statusText.includes(secret), false, `public status leaked ${secret}`);
      }

      // Missing GPS and no proof -> 400 VERIFICATION_REQUIRED, no alert stored.
      const missing = await postAlert(harness.baseUrl, vehicle.qrToken, {
        ua: 'VerifyScanner-Missing',
        json: { reasonCode: 'lights_on' },
      });
      assert.equal(missing.res.status, 400);
      assert.equal(missing.json.error.code, 'VERIFICATION_REQUIRED');
      assert.equal(await countAlerts(harness, vehicle.id), 1);

      // >200m without proof -> 403 with exact generic message and no distance/coord leak.
      const far = { scannerLat: spotLat + 0.05, scannerLng: spotLng + 0.05 };
      const farRes = await postAlert(harness.baseUrl, vehicle.qrToken, {
        ua: 'VerifyScanner-Far',
        json: { reasonCode: 'blocking_exit', ...far },
      });
      assert.equal(farRes.res.status, 403);
      assert.equal(farRes.json.error.code, 'LOCATION_TOO_FAR');
      assert.equal(
        farRes.json.error.message,
        'You must be near the parked vehicle to send an alert.'
      );
      for (const secret of [
        note,
        String(spotLat),
        String(spotLng),
        'distance',
        'meters',
        'gps_verified',
        'scanner_hash',
      ]) {
        assert.equal(farRes.text.includes(secret), false, `403 leaked ${secret}`);
      }
      assert.equal(await countAlerts(harness, vehicle.id), 1);

      // >200m WITH a live proof -> accepted as live_camera.
      const exif = await makeExifJpeg('FARPROOF');
      const farProofForm = buildAlertForm(
        {
          reasonCode: 'blocking_exit',
          scannerLat: String(far.scannerLat),
          scannerLng: String(far.scannerLng),
        },
        { buffer: exif.buffer }
      );
      const farWithProof = await postAlert(harness.baseUrl, vehicle.qrToken, {
        ua: 'VerifyScanner-FarProof',
        form: farProofForm,
      });
      assert.equal(farWithProof.res.status, 201);
      const farAlert = await harness.instance.db.get<AlertRow>(
        'SELECT * FROM alerts WHERE id = ?',
        farWithProof.json.alertId
      );
      assert.ok(farAlert);
      assert.equal(farAlert.verification_type, 'live_camera');
      assert.equal(farAlert.distance_meters, null);
      assert.ok(farAlert.proof_data_url?.startsWith('data:image/webp;base64,'));
      assert.ok(farAlert.proof_expires_at);
      assert.equal(await countAlerts(harness, vehicle.id), 2);
    });
  });

  it('requires sanitized live camera proof when no parking spot is saved', async () => {
    await withHarness(async (harness) => {
      const owner = await register(harness, '9811100301');
      const stranger = await register(harness, '9811100302', 'Stranger User');
      const vehicle = await createVehicle(harness, owner.token);

      const scanRes = await fetch(`${harness.baseUrl}/api/scan/${vehicle.qrToken}`);
      const scanText = await scanRes.text();
      assert.equal(scanRes.status, 200);
      assert.equal(scanText.includes('requiresLocationMatch'), true);
      assert.equal(
        (JSON.parse(scanText) as { requiresLocationMatch: boolean }).requiresLocationMatch,
        false
      );

      // No spot + no proof -> 400 VERIFICATION_REQUIRED.
      const noProof = await postAlert(harness.baseUrl, vehicle.qrToken, {
        ua: 'ProofScanner-NoProof',
        json: { reasonCode: 'blocking_exit' },
      });
      assert.equal(noProof.res.status, 400);
      assert.equal(noProof.json.error.code, 'VERIFICATION_REQUIRED');
      assert.equal(await countAlerts(harness, vehicle.id), 0);

      // Non-image proof disguised as JPEG -> 400 INVALID_IMAGE.
      const fakeForm = buildAlertForm(
        { reasonCode: 'blocking_exit' },
        {
          buffer: Buffer.from('<script>alert("not an image")</script>'),
          filename: 'fake.jpg',
          type: 'image/jpeg',
        }
      );
      const fake = await postAlert(harness.baseUrl, vehicle.qrToken, {
        ua: 'ProofScanner-Fake',
        form: fakeForm,
      });
      assert.equal(fake.res.status, 400);
      assert.equal(fake.json.error.code, 'INVALID_IMAGE');

      // Oversized proof (>500 KB) rejected by multipart middleware.
      const bigForm = buildAlertForm(
        { reasonCode: 'blocking_exit' },
        {
          buffer: Buffer.alloc(MAX_PROOF_BYTES + 1024, 0x41),
          filename: 'big.jpg',
          type: 'image/jpeg',
        }
      );
      const big = await postAlert(harness.baseUrl, vehicle.qrToken, {
        ua: 'ProofScanner-Big',
        form: bigForm,
      });
      assert.equal(big.res.status, 413);
      assert.equal(big.json.error.code, 'FILE_TOO_LARGE');
      assert.equal(await countAlerts(harness, vehicle.id), 0);

      // Real JPEG with EXIF metadata -> resized WebP without metadata stored.
      const exif = await makeExifJpeg('PROOFEXIF');
      assert.ok(exif.buffer.length <= MAX_PROOF_BYTES);
      const inputMeta = await sharp(exif.buffer).metadata();
      assert.ok(inputMeta.exif && inputMeta.exif.length > 0);

      const okForm = buildAlertForm(
        {
          reasonCode: 'lights_on',
          message: 'Lights are still on',
          scannerHint: 'Near pillar',
        },
        { buffer: exif.buffer, filename: 'evidence.jpg', type: 'image/jpeg' }
      );
      const ok = await postAlert(harness.baseUrl, vehicle.qrToken, {
        ua: 'ProofScanner-Real',
        form: okForm,
      });
      assert.equal(ok.res.status, 201);
      const alertId = ok.json.alertId as string;
      for (const secret of [
        'data:image',
        'base64',
        'proof_data_url',
        'scanner_hash',
        'PROOFEXIF',
      ]) {
        assert.equal(ok.text.includes(secret), false, `alert create leaked ${secret}`);
      }

      const row = await harness.instance.db.get<AlertRow>(
        'SELECT * FROM alerts WHERE id = ?',
        alertId
      );
      assert.ok(row);
      assert.equal(row.verification_type, 'live_camera');
      assert.equal(row.distance_meters, null);
      assert.match(row.proof_data_url ?? '', /^data:image\/webp;base64,/);
      const base64 = row.proof_data_url!.split(',')[1]!;
      const stored = Buffer.from(base64, 'base64');
      assert.ok(stored.length <= MAX_PROOF_BYTES);
      assert.ok(stored.length > 0);

      const storedMeta = await sharp(stored).metadata();
      assert.equal(storedMeta.format, 'webp');
      assert.ok((storedMeta.width ?? 0) <= 1080);
      assert.ok((storedMeta.height ?? 0) <= 1080);
      assert.equal(storedMeta.exif, undefined);
      for (const marker of exif.markers) {
        assert.equal(
          stored.includes(Buffer.from(marker)),
          false,
          `stored proof leaked EXIF marker ${marker}`
        );
      }

      assert.ok(row.proof_expires_at);
      const createdMs = Date.parse(row.created_at);
      const expiresMs = Date.parse(row.proof_expires_at!);
      assert.ok(Number.isFinite(expiresMs));
      assert.ok(expiresMs >= createdMs + PROOF_TTL_MS - 5_000);
      assert.ok(expiresMs <= createdMs + PROOF_TTL_MS + 5_000);
      assert.match(row.scanner_hash ?? '', /^[0-9a-f]{64}$/);

      // Owner inbox exposes only metadata, never the base64 blob or raw scanner hash.
      const inbox = await fetchOwnerAlerts(harness, owner.token);
      assert.equal(inbox.res.status, 200);
      for (const secret of [
        'data:image',
        'base64',
        row.proof_data_url!,
        row.scanner_hash!,
        'scanner_hash',
      ]) {
        assert.equal(inbox.text.includes(secret), false, `owner inbox leaked ${secret}`);
      }
      const item = inbox.alerts.find((a) => a.id === alertId);
      assert.ok(item);
      assert.equal(item.verificationType, 'live_camera');
      assert.equal(item.hasProof, true);
      assert.equal(item.proofExpiresAt, row.proof_expires_at);
      assert.equal(item.distanceMeters, null);
      assert.equal(item.isScannerMuted, false);
      assert.equal('proofDataUrl' in item, false);
      assert.equal('scannerHash' in item, false);

      // Proof endpoint: auth + ownership enforced, returns WebP with private cache headers.
      const proofUrl = `${harness.baseUrl}/api/alerts/${alertId}/proof`;
      const unauth = await fetch(proofUrl);
      assert.equal(unauth.status, 401);
      const invalidAuth = await fetch(proofUrl, {
        headers: { Authorization: 'Bearer not-a-real-token' },
      });
      assert.equal(invalidAuth.status, 401);
      const foreign = await fetch(proofUrl, {
        headers: { Authorization: `Bearer ${stranger.token}` },
      });
      assert.equal(foreign.status, 403);
      const ownerProof = await fetch(proofUrl, {
        headers: { Authorization: `Bearer ${owner.token}` },
      });
      assert.equal(ownerProof.status, 200);
      assert.equal(ownerProof.headers.get('content-type'), 'image/webp');
      assert.equal(ownerProof.headers.get('cache-control'), 'private, max-age=300');
      assert.equal(ownerProof.headers.get('x-content-type-options'), 'nosniff');
      const served = Buffer.from(await ownerProof.arrayBuffer());
      assert.equal(served.length, stored.length);
      assert.equal((await sharp(served).metadata()).format, 'webp');
      assert.equal(served.includes(Buffer.from('PROOFEXIF')), false);

      // Public status endpoint never exposes proof/verification internals.
      const publicStatus = await fetch(
        `${harness.baseUrl}/api/scan/${vehicle.qrToken}/alerts/${alertId}?viewToken=${encodeURIComponent(
          ok.json.scannerViewToken
        )}`
      );
      const publicStatusText = await publicStatus.text();
      assert.equal(publicStatus.status, 200);
      for (const secret of [
        'proof',
        'verification',
        'scanner_hash',
        'data:image',
        row.proof_data_url!,
        row.scanner_hash!,
        'PROOFEXIF',
      ]) {
        assert.equal(publicStatusText.includes(secret), false, `public status leaked ${secret}`);
      }
    });
  });

  it('refuses expired proofs and lazily purges expired proofs and scanner mutes', async () => {
    await withHarness(async (harness) => {
      const owner = await register(harness, '9811100401');
      const vehicle = await createVehicle(harness, owner.token);
      const exif = await makeExifJpeg('EXPIREPROOF');

      const sendProofAlert = (ua: string) =>
        postAlert(harness.baseUrl, vehicle.qrToken, {
          ua,
          form: buildAlertForm({ reasonCode: 'other' }, { buffer: exif.buffer }),
        });

      const first = await sendProofAlert('ExpireScanner-1');
      assert.equal(first.res.status, 201);
      const second = await sendProofAlert('ExpireScanner-2');
      assert.equal(second.res.status, 201);
      const firstId = first.json.alertId as string;
      const secondId = second.json.alertId as string;

      const initialInbox = await fetchOwnerAlerts(harness, owner.token);
      assert.equal(
        initialInbox.alerts.filter((a) => a.hasProof === true).length,
        2
      );

      const past = new Date(Date.now() - 60_000).toISOString();

      // Expire the first proof: endpoint returns 404 and clears the blob.
      await harness.instance.db.run(
        'UPDATE alerts SET proof_expires_at = ? WHERE id = ?',
        past,
        firstId
      );
      const expiredProofRes = await fetch(
        `${harness.baseUrl}/api/alerts/${firstId}/proof`,
        { headers: { Authorization: `Bearer ${owner.token}` } }
      );
      assert.equal(expiredProofRes.status, 404);
      const expiredProofJson = (await expiredProofRes.json()) as {
        error: { code: string };
      };
      assert.equal(expiredProofJson.error.code, 'NOT_FOUND');
      const firstRow = await harness.instance.db.get<AlertRow>(
        'SELECT * FROM alerts WHERE id = ?',
        firstId
      );
      assert.equal(firstRow?.proof_data_url, null);

      // Expire the second proof: reading owner inbox purges it and reports hasProof=false.
      await harness.instance.db.run(
        'UPDATE alerts SET proof_expires_at = ? WHERE id = ?',
        past,
        secondId
      );
      const inboxAfterExpiry = await fetchOwnerAlerts(harness, owner.token);
      assert.equal(inboxAfterExpiry.res.status, 200);
      const secondItem = inboxAfterExpiry.alerts.find((a) => a.id === secondId);
      assert.ok(secondItem);
      assert.equal(secondItem.hasProof, false);
      const secondRow = await harness.instance.db.get<AlertRow>(
        'SELECT * FROM alerts WHERE id = ?',
        secondId
      );
      assert.equal(secondRow?.proof_data_url, null);
      const secondProof = await fetch(
        `${harness.baseUrl}/api/alerts/${secondId}/proof`,
        { headers: { Authorization: `Bearer ${owner.token}` } }
      );
      assert.equal(secondProof.status, 404);

      // Lazy cleanup also removes expired scanner mutes.
      const expiredMuteId = 'expired-mute-row';
      await harness.instance.db.run(
        `INSERT INTO blocked_scanners (id, vehicle_id, scanner_hash, expires_at, created_at)
         VALUES (?, ?, ?, ?, ?)`,
        expiredMuteId,
        vehicle.id,
        'b'.repeat(64),
        past,
        past
      );
      const cleanupInbox = await fetchOwnerAlerts(harness, owner.token);
      assert.equal(cleanupInbox.res.status, 200);
      const expiredMute = await harness.instance.db.get<BlockedScannerRow>(
        'SELECT * FROM blocked_scanners WHERE id = ?',
        expiredMuteId
      );
      assert.equal(expiredMute, undefined);
    });
  });

  it('enforces a per-scanner 3-minute cooldown and lets other scanners or later attempts through', async () => {
    await withHarness(async (harness) => {
      const owner = await register(harness, '9811100501');
      const vehicle = await createVehicle(harness, owner.token, 'DL01AB1234', 'White Swift');
      const secondVehicle = await createVehicle(
        harness,
        owner.token,
        'DL02CD5678',
        'Blue Baleno'
      );
      const lat = 19.076;
      const lng = 72.8777;
      assert.equal((await saveSpot(harness, owner.token, vehicle.id, lat, lng)).status, 200);
      assert.equal(
        (await saveSpot(harness, owner.token, secondVehicle.id, lat, lng)).status,
        200
      );
      const near = { scannerLat: lat + 0.0002, scannerLng: lng + 0.0002 };
      const scannerA = 'CooldownScanner-A';

      const first = await postAlert(harness.baseUrl, vehicle.qrToken, {
        ua: scannerA,
        json: { reasonCode: 'blocking_exit', ...near },
      });
      assert.equal(first.res.status, 201);
      const firstId = first.json.alertId as string;

      const second = await postAlert(harness.baseUrl, vehicle.qrToken, {
        ua: scannerA,
        json: { reasonCode: 'lights_on', ...near },
      });
      assert.equal(second.res.status, 429);
      assert.equal(second.json.error.code, 'RATE_LIMITED');
      const retryAfter = second.res.headers.get('retry-after');
      assert.ok(retryAfter);
      const retrySeconds = Number(retryAfter);
      assert.ok(retrySeconds >= 1 && retrySeconds <= 180);
      assert.equal(await countAlerts(harness, vehicle.id), 1);

      // Another scanner (different User-Agent) is not affected by scanner A's cooldown.
      const otherScanner = await postAlert(harness.baseUrl, vehicle.qrToken, {
        ua: 'CooldownScanner-B',
        json: { reasonCode: 'lights_on', ...near },
      });
      assert.equal(otherScanner.res.status, 201);
      assert.equal(await countAlerts(harness, vehicle.id), 2);

      // The same scanner on another vehicle is independent.
      const otherVehicle = await postAlert(harness.baseUrl, secondVehicle.qrToken, {
        ua: scannerA,
        json: { reasonCode: 'other', ...near },
      });
      assert.equal(otherVehicle.res.status, 201);

      // After the 3-minute window passes (simulated by aging the first alert), scanner A can alert again.
      const fourMinutesAgo = new Date(Date.now() - 4 * 60 * 1000).toISOString();
      await harness.instance.db.run(
        'UPDATE alerts SET created_at = ? WHERE id = ?',
        fourMinutesAgo,
        firstId
      );
      const afterCooldown = await postAlert(harness.baseUrl, vehicle.qrToken, {
        ua: scannerA,
        json: { reasonCode: 'window_open', ...near },
      });
      assert.equal(afterCooldown.res.status, 201);
      assert.equal(await countAlerts(harness, vehicle.id), 3);
    });
  });

  it('mutes a scanner for 24 hours and silently drops repeat alerts without notifying the owner', async () => {
    await withHarness(async (harness) => {
      const owner = await register(harness, '9811100601');
      const stranger = await register(harness, '9811100602', 'Stranger User');
      const vehicle = await createVehicle(harness, owner.token);
      const exif = await makeExifJpeg('MUTEPROOF');
      const scannerUa = 'MuteScanner-A';

      const first = await postAlert(harness.baseUrl, vehicle.qrToken, {
        ua: scannerUa,
        form: buildAlertForm(
          { reasonCode: 'blocking_exit', message: 'First real alert' },
          { buffer: exif.buffer }
        ),
      });
      assert.equal(first.res.status, 201);
      const alertId = first.json.alertId as string;
      assert.deepEqual(harness.dispatchedAlertIds, [alertId]);

      const beforeMuteInbox = await fetchOwnerAlerts(harness, owner.token);
      const beforeItem = beforeMuteInbox.alerts.find((a) => a.id === alertId);
      assert.ok(beforeItem);
      assert.equal(beforeItem.isScannerMuted, false);

      const muteUrl = `${harness.baseUrl}/api/alerts/${alertId}/mute-scanner`;
      const unauth = await fetch(muteUrl, { method: 'POST' });
      assert.equal(unauth.status, 401);
      const foreign = await fetch(muteUrl, {
        method: 'POST',
        headers: { Authorization: `Bearer ${stranger.token}` },
      });
      assert.equal(foreign.status, 403);

      const mute = await fetch(muteUrl, {
        method: 'POST',
        headers: { Authorization: `Bearer ${owner.token}` },
      });
      assert.equal(mute.status, 200);
      const muteJson = (await mute.json()) as { ok: boolean; mutedUntil: string };
      assert.equal(muteJson.ok, true);
      const mutedUntilMs = Date.parse(muteJson.mutedUntil);
      assert.ok(Number.isFinite(mutedUntilMs));
      const remainingMs = mutedUntilMs - Date.now();
      assert.ok(remainingMs > 23 * 60 * 60 * 1000);
      assert.ok(remainingMs <= 24 * 60 * 60 * 1000 + 5_000);

      const alertRow = await harness.instance.db.get<AlertRow>(
        'SELECT * FROM alerts WHERE id = ?',
        alertId
      );
      assert.ok(alertRow?.scanner_hash);
      const muteRow = await harness.instance.db.get<BlockedScannerRow>(
        'SELECT * FROM blocked_scanners WHERE vehicle_id = ? AND scanner_hash = ?',
        vehicle.id,
        alertRow.scanner_hash
      );
      assert.ok(muteRow);
      assert.equal(muteRow.expires_at, muteJson.mutedUntil);

      const mutedInbox = await fetchOwnerAlerts(harness, owner.token);
      assert.equal(mutedInbox.res.status, 200);
      for (const secret of ['scanner_hash', alertRow.scanner_hash]) {
        assert.equal(mutedInbox.text.includes(secret), false, `muted inbox leaked ${secret}`);
      }
      const mutedItem = mutedInbox.alerts.find((a) => a.id === alertId);
      assert.ok(mutedItem);
      assert.equal(mutedItem.isScannerMuted, true);

      // Muting again upserts a single row instead of duplicating it.
      const muteAgain = await fetch(muteUrl, {
        method: 'POST',
        headers: { Authorization: `Bearer ${owner.token}` },
      });
      assert.equal(muteAgain.status, 200);
      const muteRows = await harness.instance.db.all<BlockedScannerRow>(
        'SELECT * FROM blocked_scanners WHERE vehicle_id = ? AND scanner_hash = ?',
        vehicle.id,
        alertRow.scanner_hash
      );
      assert.equal(muteRows.length, 1);

      // Repeat alert from the muted scanner looks accepted (201) but creates no alert and sends no notification.
      // Omitting proof proves the mute check runs before verification.
      const fake = await postAlert(harness.baseUrl, vehicle.qrToken, {
        ua: scannerUa,
        json: { reasonCode: 'lights_on', message: 'Spam repeat' },
      });
      assert.equal(fake.res.status, 201);
      assert.notEqual(fake.json.alertId, alertId);
      assert.equal(fake.json.status, 'sent');
      assert.ok(Array.isArray(fake.json.deliveryChannels));
      assert.ok(fake.json.scannerViewToken);
      for (const secret of ['mute', 'blocked', 'scanner_hash', alertRow.scanner_hash]) {
        assert.equal(fake.text.includes(secret), false, `muted response leaked ${secret}`);
      }
      await new Promise((resolve) => setTimeout(resolve, 50));
      assert.equal(await countAlerts(harness, vehicle.id), 1);
      assert.deepEqual(harness.dispatchedAlertIds, [alertId]);
      const fakeRow = await harness.instance.db.get<AlertRow>(
        'SELECT * FROM alerts WHERE id = ?',
        fake.json.alertId
      );
      assert.equal(fakeRow, undefined);

      // Once the mute expires it is purged and the scanner must verify again.
      const expiredAt = new Date(Date.now() - 1_000).toISOString();
      await harness.instance.db.run(
        'UPDATE blocked_scanners SET expires_at = ? WHERE vehicle_id = ? AND scanner_hash = ?',
        expiredAt,
        vehicle.id,
        alertRow.scanner_hash
      );
      const afterExpiryInbox = await fetchOwnerAlerts(harness, owner.token);
      assert.equal(afterExpiryInbox.res.status, 200);
      const expiredMuteRows = await harness.instance.db.all<BlockedScannerRow>(
        'SELECT * FROM blocked_scanners WHERE vehicle_id = ? AND scanner_hash = ?',
        vehicle.id,
        alertRow.scanner_hash
      );
      assert.equal(expiredMuteRows.length, 0);

      // Age the original alert past the 3-minute cooldown so verification is what rejects.
      await harness.instance.db.run(
        'UPDATE alerts SET created_at = ? WHERE id = ?',
        new Date(Date.now() - 4 * 60 * 1000).toISOString(),
        alertId
      );
      const afterExpiryAlert = await postAlert(harness.baseUrl, vehicle.qrToken, {
        ua: scannerUa,
        json: { reasonCode: 'lights_on' },
      });
      assert.equal(afterExpiryAlert.res.status, 400);
      assert.equal(afterExpiryAlert.json.error.code, 'VERIFICATION_REQUIRED');
      assert.equal(await countAlerts(harness, vehicle.id), 1);
    });
  });

  it('builds human-readable verification badges for owner notifications', () => {
    assert.equal(
      getVerificationBadge({ verification_type: 'gps_verified', distance_meters: 42 }),
      'Verified Nearby (42m)'
    );
    assert.equal(
      getVerificationBadge({ verification_type: 'gps_verified', distance_meters: 0 }),
      'Verified Nearby (0m)'
    );
    assert.equal(
      getVerificationBadge({ verification_type: 'gps_verified', distance_meters: null }),
      'Verified Nearby'
    );
    assert.equal(
      getVerificationBadge({ verification_type: 'live_camera', distance_meters: null }),
      'Live Camera Verified'
    );
    assert.equal(
      getVerificationBadge({ verification_type: null, distance_meters: null }),
      null
    );
  });
});
