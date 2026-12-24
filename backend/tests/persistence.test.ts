import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import sharp from 'sharp';
import { createApp, type AppInstance } from '../src/app.js';
import { convertPlaceholders } from '../src/db.js';

function listen(instance: AppInstance): Promise<{
  server: ReturnType<AppInstance['app']['listen']>;
  baseUrl: string;
}> {
  return new Promise((resolve) => {
    const server = instance.app.listen(0, '127.0.0.1', () => {
      const address = server.address() as AddressInfo;
      resolve({ server, baseUrl: `http://127.0.0.1:${address.port}` });
    });
  });
}

function closeServer(server: ReturnType<AppInstance['app']['listen']>): Promise<void> {
  return new Promise((resolve, reject) => {
    if (!server.listening) {
      resolve();
      return;
    }
    server.close((err) => (err ? reject(err) : resolve()));
  });
}

test('persists SQLite users, QR tokens, and DB-backed photos across restarts', async () => {
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'parkping-persist-'));
  const dbPath = path.join(tempDir, 'parkping.sqlite');
  const uploadDir = path.join(tempDir, 'uploads');

  const makeInstance = () =>
    createApp({
      configOverrides: {
        databaseUrl: null,
        dbPath,
        uploadDir,
        sessionSecret: 'persistence-test-secret',
        frontendOrigin: 'http://localhost:5173',
      },
      notificationDispatcher: async () => ['in_app'],
    });

  let instance = makeInstance();
  let running = await listen(instance);

  try {
    const jpeg = await sharp({
      create: {
        width: 64,
        height: 64,
        channels: 3,
        background: { r: 205, g: 120, b: 80 },
      },
    })
      .jpeg()
      .toBuffer();

    const form = new FormData();
    form.set('name', 'Persistence Tester');
    form.set('phone', '9000012345');
    form.set('password', 'pin1234');
    form.set('plateNumber', 'DL01AB1234');
    form.set('vehicleType', 'car');
    form.set('vehicleLabel', 'Persistent Swift');
    form.set('photo', new Blob([new Uint8Array(jpeg)], { type: 'image/jpeg' }), 'car.jpg');

    const onboardRes = await fetch(`${running.baseUrl}/api/onboarding`, {
      method: 'POST',
      body: form,
    });
    assert.equal(onboardRes.status, 201);
    const onboard = (await onboardRes.json()) as {
      vehicle: { qrToken: string; photoUrl: string | null };
    };
    const { qrToken, photoUrl } = onboard.vehicle;
    assert.ok(photoUrl?.startsWith('/uploads/vehicles/'));

    const firstPhoto = await fetch(`${running.baseUrl}${photoUrl}`);
    assert.equal(firstPhoto.status, 200);
    const firstBytes = Buffer.from(await firstPhoto.arrayBuffer());
    assert.equal((await sharp(firstBytes).metadata()).format, 'webp');

    await closeServer(running.server);
    await instance.close();

    // Simulate Render Free wiping the ephemeral disk on restart/sleep.
    await fs.rm(uploadDir, { recursive: true, force: true });

    instance = makeInstance();
    running = await listen(instance);

    const scanRes = await fetch(`${running.baseUrl}/api/scan/${qrToken}`);
    assert.equal(scanRes.status, 200);
    const scan = (await scanRes.json()) as { photoUrl: string | null };
    assert.equal(scan.photoUrl, photoUrl);

    const restoredPhoto = await fetch(`${running.baseUrl}${photoUrl}`);
    assert.equal(restoredPhoto.status, 200);
    const restoredBytes = Buffer.from(await restoredPhoto.arrayBuffer());
    assert.equal((await sharp(restoredBytes).metadata()).format, 'webp');

    const stored = await instance.db.get<{ photo_data_url: string | null }>(
      'SELECT photo_data_url FROM vehicles WHERE qr_token = ?',
      qrToken
    );
    assert.ok(stored?.photo_data_url?.startsWith('data:image/webp;base64,'));

    const loginRes = await fetch(`${running.baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ phone: '9000012345', password: 'pin1234' }),
    });
    assert.equal(loginRes.status, 200);
  } finally {
    await closeServer(running.server);
    await instance.close();
    await fs.rm(tempDir, { recursive: true, force: true });
  }
});

test('convertPlaceholders only rewrites ? placeholders outside quoted strings', () => {
  assert.equal(
    convertPlaceholders("UPDATE users SET name = ?, note = 'why? ok' WHERE id = ?"),
    "UPDATE users SET name = $1, note = 'why? ok' WHERE id = $2"
  );
});
