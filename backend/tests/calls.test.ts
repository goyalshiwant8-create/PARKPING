import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { WebSocket } from 'ws';
import { createApp, type AppInstance } from '../src/app.js';
import type { AppConfig } from '../src/config.js';
import {
  CALL_RECORDING_TTL_MS,
  cleanupExpiredVerificationData,
  type AlertRow,
  type UserRow,
} from '../src/db.js';
import { buildIceServers } from '../src/services/callSignaling.js';
import { MAX_CALL_RECORDING_BYTES } from '../src/utils/audio.js';

interface TestHarness {
  instance: AppInstance;
  baseUrl: string;
  wsUrl: string;
  tempDir: string;
  sockets: Set<WebSocket>;
  close: () => Promise<void>;
}

interface HarnessOptions {
  ringTimeoutMs?: number;
  maxCallDurationMs?: number;
  heartbeatMs?: number;
  configOverrides?: Partial<AppConfig>;
}

async function createHarness(options: HarnessOptions = {}): Promise<TestHarness> {
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'parkping-calls-test-'));
  const instance = createApp({
    configOverrides: {
      databaseUrl: null,
      dbPath: path.join(tempDir, 'test.sqlite'),
      uploadDir: path.join(tempDir, 'uploads'),
      sessionSecret: 'calls-test-secret-key-for-automated-suite-only',
      frontendOrigin: 'http://localhost:5173',
      telegramBotToken: null,
      telegramBotUsername: 'ParkPingTestBot',
      telegramWebhookSecret: null,
      smtpHost: null,
      vapidPublicKey: null,
      vapidPrivateKey: null,
      turnUrl: null,
      turnUsername: null,
      turnCredential: null,
      scanAlertLimitPerWindow: 100,
      scanAlertWindowMs: 60_000,
      ...options.configOverrides,
    },
    callTiming: {
      ringTimeoutMs: options.ringTimeoutMs ?? 25_000,
      maxCallDurationMs: options.maxCallDurationMs ?? 120_000,
      heartbeatMs: options.heartbeatMs ?? 20_000,
    },
  });

  const server = instance.app.listen(0, '127.0.0.1');
  await new Promise<void>((resolve) => server.once('listening', () => resolve()));
  const address = server.address() as AddressInfo;
  const baseUrl = `http://127.0.0.1:${address.port}`;
  const sockets = new Set<WebSocket>();

  return {
    instance,
    baseUrl,
    wsUrl: `${baseUrl.replace(/^http/, 'ws')}/ws/call`,
    tempDir,
    sockets,
    close: async () => {
      for (const ws of sockets) {
        try {
          ws.terminate();
        } catch {
          /* ignore */
        }
      }
      sockets.clear();
      await new Promise<void>((resolve, reject) =>
        server.close((err) => (err ? reject(err) : resolve()))
      );
      await instance.close();
      await fs.rm(tempDir, { recursive: true, force: true });
    },
  };
}

async function withHarness(
  options: HarnessOptions,
  fn: (harness: TestHarness) => Promise<void>
): Promise<void> {
  const harness = await createHarness(options);
  try {
    await fn(harness);
  } finally {
    await harness.close();
  }
}

async function apiRequest(
  url: string,
  options: Omit<RequestInit, 'body'> & {
    token?: string;
    json?: unknown;
    form?: FormData;
    body?: BodyInit | null;
  } = {}
): Promise<{
  res: Response;
  text: string;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  json: any;
}> {
  const { token, json, form, headers: inputHeaders, ...rest } = options;
  const headers = new Headers(inputHeaders);
  if (token) headers.set('Authorization', `Bearer ${token}`);
  let body: BodyInit | null | undefined = options.body;
  if (json !== undefined) {
    headers.set('Content-Type', 'application/json');
    body = JSON.stringify(json);
  } else if (form) {
    body = form;
  }

  const res = await fetch(url, { ...rest, headers, body });
  const text = await res.text();
  let parsed: unknown = null;
  if (text) {
    try {
      parsed = JSON.parse(text);
    } catch {
      parsed = null;
    }
  }
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return { res, text, json: parsed as any };
}

interface RegisteredOwner {
  token: string;
  userId: string;
}

async function registerOwner(
  harness: TestHarness,
  phone: string,
  name = 'Call Owner'
): Promise<RegisteredOwner> {
  const { res, json } = await apiRequest(`${harness.baseUrl}/api/auth/register`, {
    method: 'POST',
    json: {
      name,
      phone,
      password: 'pin1234',
      email: `calls-${phone}@example.com`,
    },
  });
  assert.equal(res.status, 201);
  return { token: json.token as string, userId: json.user.id as string };
}

async function createVehicle(
  harness: TestHarness,
  token: string,
  plateNumber = 'KA01AB1234',
  vehicleLabel = 'White Swift Dzire'
): Promise<{ id: string; qrToken: string }> {
  const form = new FormData();
  form.set('plateNumber', plateNumber);
  form.set('vehicleType', 'car');
  form.set('vehicleLabel', vehicleLabel);
  const { res, json } = await apiRequest(`${harness.baseUrl}/api/vehicles`, {
    method: 'POST',
    token,
    form,
  });
  assert.equal(res.status, 201);
  return { id: json.vehicle.id as string, qrToken: json.vehicle.qrToken as string };
}

interface StartedCall {
  roomId: string;
  scannerToken: string;
  alertId: string;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  iceServers: any[];
}

async function startCall(
  harness: TestHarness,
  qrToken: string,
  userAgent: string
): Promise<{ res: Response; text: string; json: any; call: StartedCall | null }> {
  const result = await apiRequest(`${harness.baseUrl}/api/scan/${qrToken}/call`, {
    method: 'POST',
    headers: { 'User-Agent': userAgent },
  });
  const call =
    result.res.status === 201
      ? (result.json as StartedCall)
      : null;
  return { ...result, call };
}

async function getIncomingCall(
  harness: TestHarness,
  token: string
): Promise<{ res: Response; json: any }> {
  const { res, json } = await apiRequest(`${harness.baseUrl}/api/alerts/incoming-call`, {
    token,
  });
  return { res, json };
}

interface CallSocketClient {
  ws: WebSocket;
  messages: Record<string, unknown>[];
  waitForMessage: (
    predicate: (message: Record<string, unknown>) => boolean,
    timeoutMs?: number,
    label?: string
  ) => Promise<Record<string, unknown>>;
  waitForClose: (timeoutMs?: number) => Promise<{ code: number; reason: string }>;
}

interface ClientOptions {
  origin?: string;
}

async function connectCallSocket(
  harness: TestHarness,
  url: string,
  options: ClientOptions = {}
): Promise<CallSocketClient> {
  const ws = new WebSocket(url, {
    origin: options.origin,
  });
  harness.sockets.add(ws);

  const messages: Record<string, unknown>[] = [];
  let closeInfo: { code: number; reason: string } | null = null;
  interface Waiter {
    predicate: (message: Record<string, unknown>) => boolean;
    resolve: (message: Record<string, unknown>) => void;
    reject: (err: Error) => void;
    timer: NodeJS.Timeout;
    label: string;
  }
  const waiters: Waiter[] = [];

  const rejectWaiters = (reason: string) => {
    while (waiters.length > 0) {
      const waiter = waiters.shift()!;
      clearTimeout(waiter.timer);
      waiter.reject(new Error(reason));
    }
  };

  const consume = (message: Record<string, unknown>) => {
    const index = waiters.findIndex((waiter) => waiter.predicate(message));
    if (index >= 0) {
      const [waiter] = waiters.splice(index, 1);
      if (waiter) {
        clearTimeout(waiter.timer);
        waiter.resolve(message);
      }
      return;
    }
    messages.push(message);
  };

  ws.on('message', (data) => {
    let parsed: unknown;
    try {
      parsed = JSON.parse(data.toString());
    } catch {
      return;
    }
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      consume(parsed as Record<string, unknown>);
    }
  });

  ws.on('close', (code, reason) => {
    closeInfo = { code, reason: reason.toString() };
    harness.sockets.delete(ws);
    rejectWaiters(`Socket closed (${code} ${reason.toString()}) while waiting for message`);
  });

  await new Promise<void>((resolve, reject) => {
    let settled = false;
    ws.once('open', () => {
      if (settled) return;
      settled = true;
      resolve();
    });
    ws.once('error', (err) => {
      if (settled) return;
      settled = true;
      harness.sockets.delete(ws);
      reject(err);
    });
  });
  ws.on('error', () => {
    /* Close/error handlers above reject pending waiters. */
  });

  const waitForMessage = (
    predicate: (message: Record<string, unknown>) => boolean,
    timeoutMs = 2500,
    label = 'message'
  ): Promise<Record<string, unknown>> => {
    const existingIndex = messages.findIndex(predicate);
    if (existingIndex >= 0) {
      const [existing] = messages.splice(existingIndex, 1);
      return Promise.resolve(existing!);
    }
    return new Promise<Record<string, unknown>>((resolve, reject) => {
      const waiter = {
        predicate,
        resolve,
        reject,
        label,
        timer: setTimeout(() => {
          const idx = waiters.indexOf(waiter);
          if (idx >= 0) waiters.splice(idx, 1);
          reject(new Error(`Timed out waiting for ${label}`));
        }, timeoutMs),
      };
      waiters.push(waiter);
    });
  };

  const waitForClose = (timeoutMs = 2500): Promise<{ code: number; reason: string }> => {
    if (closeInfo) return Promise.resolve(closeInfo);
    if (ws.readyState === WebSocket.CLOSED) {
      return Promise.resolve(closeInfo ?? { code: 1006, reason: '' });
    }
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        reject(new Error('Timed out waiting for socket close'));
      }, timeoutMs);
      ws.once('close', (code, reason) => {
        clearTimeout(timer);
        resolve({ code, reason: reason.toString() });
      });
    });
  };

  return { ws, messages, waitForMessage, waitForClose };
}

function expectUpgradeRejected(
  harness: TestHarness,
  url: string,
  options: ClientOptions = {}
): Promise<number> {
  return new Promise<number>((resolve, reject) => {
    const ws = new WebSocket(url, { origin: options.origin });
    harness.sockets.add(ws);
    let settled = false;
    const finish = (status: number) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      harness.sockets.delete(ws);
      try {
        ws.terminate();
      } catch {
        /* ignore */
      }
      resolve(status);
    };
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      harness.sockets.delete(ws);
      try {
        ws.terminate();
      } catch {
        /* ignore */
      }
      reject(new Error('Timed out waiting for rejected WebSocket upgrade'));
    }, 3000);

    ws.on('unexpected-response', (_req, res) => {
      const status = res.statusCode ?? 0;
      res.resume();
      finish(status);
    });
    ws.on('open', () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      harness.sockets.delete(ws);
      try {
        ws.close();
      } catch {
        /* ignore */
      }
      reject(new Error('Expected WebSocket upgrade to be rejected'));
    });
    ws.on('error', (err) => {
      if (settled) return;
      const match = /Unexpected server response: (\d+)/.exec(err.message);
      if (match) {
        finish(Number(match[1]));
        return;
      }
      settled = true;
      clearTimeout(timer);
      harness.sockets.delete(ws);
      reject(err);
    });
  });
}

function callSocketUrl(
  harness: TestHarness,
  roomId: string,
  token: string
): string {
  return `${harness.wsUrl}?roomId=${encodeURIComponent(roomId)}&token=${encodeURIComponent(token)}`;
}

async function waitForCondition(
  check: () => Promise<boolean> | boolean,
  label: string,
  timeoutMs = 2000
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await check()) return;
    await new Promise((resolve) => setTimeout(resolve, 15));
  }
  throw new Error(`Timed out waiting for ${label}`);
}

async function countAlerts(harness: TestHarness, vehicleId: string): Promise<number> {
  const row = await harness.instance.db.get<{ count: number }>(
    'SELECT COUNT(*) AS count FROM alerts WHERE vehicle_id = ?',
    vehicleId
  );
  return Number(row?.count ?? 0);
}

function buildRecordingForm(
  bytes: Buffer,
  options: { mime?: string; filename?: string; durationSec?: string } = {}
): FormData {
  const form = new FormData();
  if (options.durationSec !== undefined) {
    form.set('durationSec', options.durationSec);
  }
  form.set(
    'recording',
    new Blob([new Uint8Array(bytes)], { type: options.mime ?? 'audio/webm' }),
    options.filename ?? 'call.webm'
  );
  return form;
}

describe('ParkPing Free Private Voice Calls', () => {
  it('builds ICE servers with STUN and only adds TURN when all credentials are configured', () => {
    const stunOnly = buildIceServers({
      turnUrl: null,
      turnUsername: null,
      turnCredential: null,
    });
    assert.equal(stunOnly.length, 2);
    assert.ok(stunOnly.every((server) => String(server.urls).startsWith('stun:')));

    const partial = buildIceServers({
      turnUrl: 'turn:turn.example.test:3478',
      turnUsername: 'user',
      turnCredential: null,
    });
    assert.equal(partial.length, 2);

    const withTurn = buildIceServers({
      turnUrl: 'turn:turn.example.test:3478',
      turnUsername: 'user',
      turnCredential: 'secret',
    });
    assert.equal(withTurn.length, 3);
    assert.deepEqual(withTurn[2], {
      urls: 'turn:turn.example.test:3478',
      username: 'user',
      credential: 'secret',
    });
  });

  it('starts a private call with zero PII leak and exposes it only to the owner', async () => {
    await withHarness({}, async (harness) => {
      const owner = await registerOwner(harness, '9811100501', 'Private Owner');
      const vehicle = await createVehicle(harness, owner.token);
      const scanUrl = `${harness.baseUrl}/api/scan/${vehicle.qrToken}`;

      const scan = await apiRequest(scanUrl);
      assert.equal(scan.res.status, 200);
      assert.equal(scan.json.allowVoiceCalls, true);
      for (const secret of ['9811100501', 'calls-9811100501@example.com', 'Private Owner', owner.userId]) {
        assert.equal(scan.text.includes(secret), false, `public scan leaked ${secret}`);
      }

      // `voice_call` is reserved for the dedicated call endpoint, not scanner text alerts.
      const forgedReason = await apiRequest(`${scanUrl}/alert`, {
        method: 'POST',
        json: { reasonCode: 'voice_call' },
      });
      assert.equal(forgedReason.res.status, 400);

      const started = await startCall(harness, vehicle.qrToken, 'PrivateScanner-UA');
      assert.equal(started.res.status, 201);
      assert.ok(started.call);
      assert.deepEqual(
        Object.keys(started.json as Record<string, unknown>).sort(),
        ['alertId', 'iceServers', 'roomId', 'scannerToken']
      );
      const call = started.call!;
      assert.ok(call.roomId.length >= 16);
      assert.ok(call.scannerToken.length >= 24);
      assert.ok(call.alertId.length >= 16);
      assert.ok(call.iceServers.length >= 2);
      assert.ok(
        call.iceServers.some((server) =>
          Array.isArray(server.urls)
            ? server.urls.some((url: string) => url.startsWith('stun:'))
            : String(server.urls).startsWith('stun:')
        )
      );
      for (const secret of [
        '9811100501',
        'calls-9811100501@example.com',
        'Private Owner',
        owner.userId,
        'ownerToken',
        'scanner_hash',
        'PrivateScanner-UA',
      ]) {
        assert.equal(started.text.includes(secret), false, `call response leaked ${secret}`);
      }

      const room = harness.instance.callSignaling.getRoom(call.roomId);
      assert.ok(room);
      assert.equal(room.status, 'ringing');
      assert.equal(room.ownerId, owner.userId);
      assert.equal(room.alertId, call.alertId);
      assert.equal(room.vehicleId, vehicle.id);

      // Unauthenticated incoming-call lookup is rejected.
      const unauthIncoming = await apiRequest(
        `${harness.baseUrl}/api/alerts/incoming-call`
      );
      assert.equal(unauthIncoming.res.status, 401);

      const incoming = await getIncomingCall(harness, owner.token);
      assert.equal(incoming.res.status, 200);
      assert.ok(incoming.json.call);
      assert.equal(incoming.json.call.roomId, call.roomId);
      assert.equal(incoming.json.call.alertId, call.alertId);
      assert.equal(incoming.json.call.vehicleLabel, 'White Swift Dzire');
      assert.ok(typeof incoming.json.call.ownerToken === 'string');
      assert.ok(incoming.json.call.ownerToken.length >= 24);
      assert.notEqual(incoming.json.call.ownerToken, call.scannerToken);
      assert.deepEqual(incoming.json.call.iceServers, call.iceServers);
      assert.ok(Number.isFinite(Date.parse(incoming.json.call.createdAt)));

      // Persisted alert is a ringing voice_call with a hashed scanner fingerprint.
      const row = await harness.instance.db.get<AlertRow>(
        'SELECT * FROM alerts WHERE id = ?',
        call.alertId
      );
      assert.ok(row);
      assert.equal(row.reason_code, 'voice_call');
      assert.equal(row.call_status, 'ringing');
      assert.equal(row.call_duration_sec, null);
      assert.equal(row.call_recording_data_url, null);
      assert.match(row.scanner_hash ?? '', /^[0-9a-f]{64}$/);
      assert.equal(row.scanner_hash?.includes('PrivateScanner-UA'), false);

      // Owner inbox shows call metadata but never raw hashes/tokens/audio.
      const inbox = await apiRequest(`${harness.baseUrl}/api/alerts`, {
        token: owner.token,
      });
      assert.equal(inbox.res.status, 200);
      assert.equal(inbox.json.alerts.length, 1);
      const item = inbox.json.alerts[0] as Record<string, unknown>;
      assert.equal(item.id, call.alertId);
      assert.equal(item.reasonCode, 'voice_call');
      assert.equal(item.callStatus, 'ringing');
      assert.equal(item.callDurationSec, null);
      assert.equal(item.hasRecording, false);
      assert.equal(item.recordingExpiresAt, null);
      for (const secret of [
        row.scanner_hash!,
        call.scannerToken,
        incoming.json.call.ownerToken,
        'scanner_hash',
        'data:audio',
      ]) {
        assert.equal(inbox.text.includes(secret), false, `owner inbox leaked ${secret}`);
      }
    });
  });

  it('enforces call preferences, disabled calls, paused QRs, and scanner reason restrictions', async () => {
    await withHarness({}, async (harness) => {
      const owner = await registerOwner(harness, '9811100502');
      const vehicle = await createVehicle(harness, owner.token);
      const scanUrl = `${harness.baseUrl}/api/scan/${vehicle.qrToken}`;

      const initialMe = await apiRequest(`${harness.baseUrl}/api/auth/me`, {
        token: owner.token,
      });
      assert.equal(initialMe.json.user.allowVoiceCalls, true);
      assert.equal(initialMe.json.user.autoRecordCalls, true);

      const disablePrefs = await apiRequest(`${harness.baseUrl}/api/auth/preferences`, {
        method: 'PATCH',
        token: owner.token,
        json: { allowVoiceCalls: false, autoRecordCalls: false },
      });
      assert.equal(disablePrefs.res.status, 200);
      assert.equal(disablePrefs.json.user.allowVoiceCalls, false);
      assert.equal(disablePrefs.json.user.autoRecordCalls, false);

      const userRow = await harness.instance.db.get<UserRow>(
        'SELECT * FROM users WHERE id = ?',
        owner.userId
      );
      assert.equal(userRow?.allow_voice_calls, 0);
      assert.equal(userRow?.auto_record_calls, 0);

      const scanDisabled = await apiRequest(scanUrl);
      assert.equal(scanDisabled.res.status, 200);
      assert.equal(scanDisabled.json.allowVoiceCalls, false);

      const disabledCall = await startCall(harness, vehicle.qrToken, 'DisabledScanner');
      assert.equal(disabledCall.res.status, 403);
      assert.equal(disabledCall.json.error.code, 'VOICE_CALLS_DISABLED');
      assert.equal(await countAlerts(harness, vehicle.id), 0);
      assert.equal((await getIncomingCall(harness, owner.token)).json.call, null);

      const enablePrefs = await apiRequest(`${harness.baseUrl}/api/auth/preferences`, {
        method: 'PATCH',
        token: owner.token,
        json: { allowVoiceCalls: true, autoRecordCalls: true },
      });
      assert.equal(enablePrefs.res.status, 200);
      assert.equal(enablePrefs.json.user.allowVoiceCalls, true);
      assert.equal(enablePrefs.json.user.autoRecordCalls, true);
      assert.equal((await apiRequest(scanUrl)).json.allowVoiceCalls, true);

      const paused = await apiRequest(`${harness.baseUrl}/api/vehicles/${vehicle.id}`, {
        method: 'PATCH',
        token: owner.token,
        json: { isActive: false, pausedMessage: 'Parked at home' },
      });
      assert.equal(paused.res.status, 200);

      const pausedCall = await startCall(harness, vehicle.qrToken, 'PausedScanner');
      assert.equal(pausedCall.res.status, 409);
      assert.equal(pausedCall.json.error.code, 'QR_PAUSED');
      assert.equal(pausedCall.json.error.message, 'Parked at home');
      assert.equal(await countAlerts(harness, vehicle.id), 0);

      const resumed = await apiRequest(`${harness.baseUrl}/api/vehicles/${vehicle.id}`, {
        method: 'PATCH',
        token: owner.token,
        json: { isActive: true, pausedMessage: null },
      });
      assert.equal(resumed.res.status, 200);

      const resumedCall = await startCall(harness, vehicle.qrToken, 'ResumedScanner');
      assert.equal(resumedCall.res.status, 201);
      assert.ok(resumedCall.call);
      assert.equal(await countAlerts(harness, vehicle.id), 1);
    });
  });

  it('silently absorbs calls from muted scanners without rooms, alerts, or notifications', async () => {
    await withHarness({}, async (harness) => {
      const owner = await registerOwner(harness, '9811100503');
      const vehicle = await createVehicle(harness, owner.token);
      const scanUrl = `${harness.baseUrl}/api/scan/${vehicle.qrToken}`;
      const scannerUa = 'MutedScanner-UA';

      // Save a private spot so the scanner can send a verified alert and be muted.
      const spot = await apiRequest(
        `${harness.baseUrl}/api/vehicles/${vehicle.id}/parking-spot`,
        {
          method: 'POST',
          token: owner.token,
          json: { lat: 12.9716, lng: 77.5946, note: 'Level 2' },
        }
      );
      assert.equal(spot.res.status, 200);

      const firstAlert = await apiRequest(`${scanUrl}/alert`, {
        method: 'POST',
        headers: { 'User-Agent': scannerUa },
        json: {
          reasonCode: 'blocking_exit',
          scannerLat: 12.97165,
          scannerLng: 77.59465,
        },
      });
      assert.equal(firstAlert.res.status, 201);

      const mute = await apiRequest(
        `${harness.baseUrl}/api/alerts/${firstAlert.json.alertId}/mute-scanner`,
        { method: 'POST', token: owner.token }
      );
      assert.equal(mute.res.status, 200);

      const beforeAlerts = await countAlerts(harness, vehicle.id);
      assert.equal(beforeAlerts, 1);

      const firstCall = await startCall(harness, vehicle.qrToken, scannerUa);
      assert.equal(firstCall.res.status, 201);
      assert.ok(firstCall.call);
      assert.equal(harness.instance.callSignaling.getRoom(firstCall.call!.roomId), undefined);
      assert.equal(
        await harness.instance.db.get<AlertRow>(
          'SELECT * FROM alerts WHERE id = ?',
          firstCall.call!.alertId
        ),
        undefined
      );
      assert.equal(await countAlerts(harness, vehicle.id), beforeAlerts);
      assert.equal((await getIncomingCall(harness, owner.token)).json.call, null);

      // Dummy scanner credentials cannot join any real room.
      const rejected = await expectUpgradeRejected(
        harness,
        callSocketUrl(harness, firstCall.call!.roomId, firstCall.call!.scannerToken)
      );
      assert.equal(rejected, 404);

      // Muted scanners are absorbed before cooldown checks, so a repeat is still dummy 201.
      const secondCall = await startCall(harness, vehicle.qrToken, scannerUa);
      assert.equal(secondCall.res.status, 201);
      assert.ok(secondCall.call);
      assert.notEqual(secondCall.call!.roomId, firstCall.call!.roomId);
      assert.notEqual(secondCall.call!.alertId, firstCall.call!.alertId);
      assert.equal(harness.instance.callSignaling.getRoom(secondCall.call!.roomId), undefined);
      assert.equal(await countAlerts(harness, vehicle.id), beforeAlerts);
      assert.equal((await getIncomingCall(harness, owner.token)).json.call, null);

      const inbox = await apiRequest(`${harness.baseUrl}/api/alerts`, {
        token: owner.token,
      });
      assert.equal(inbox.res.status, 200);
      assert.equal(inbox.json.alerts.length, 1);
      assert.equal(inbox.json.alerts[0].reasonCode, 'blocking_exit');
    });
  });

  it('enforces the 3-minute per-scanner voice-call cooldown', async () => {
    await withHarness({}, async (harness) => {
      const owner = await registerOwner(harness, '9811100504');
      const vehicle = await createVehicle(harness, owner.token);
      const scannerUa = 'CooldownScanner-UA';

      const first = await startCall(harness, vehicle.qrToken, scannerUa);
      assert.equal(first.res.status, 201);
      assert.ok(first.call);
      assert.equal(await countAlerts(harness, vehicle.id), 1);

      const second = await startCall(harness, vehicle.qrToken, scannerUa);
      assert.equal(second.res.status, 429);
      assert.equal(second.json.error.code, 'RATE_LIMITED');
      assert.ok(typeof second.json.error.details.retryAfterSeconds === 'number');
      assert.ok(second.json.error.details.retryAfterSeconds >= 1);
      assert.ok(second.json.error.details.retryAfterSeconds <= 180);
      const retryAfter = Number(second.res.headers.get('retry-after'));
      assert.ok(Number.isFinite(retryAfter) && retryAfter >= 1);
      assert.equal(await countAlerts(harness, vehicle.id), 1);
      assert.equal(
        harness.instance.callSignaling.getRoom(first.call!.roomId) !== undefined,
        true
      );

      // Once the previous call alert is older than 3 minutes, the scanner may call again.
      const old = new Date(Date.now() - 3 * 60 * 1000 - 5_000).toISOString();
      await harness.instance.db.run(
        'UPDATE alerts SET created_at = ? WHERE id = ?',
        old,
        first.call!.alertId
      );
      const third = await startCall(harness, vehicle.qrToken, scannerUa);
      assert.equal(third.res.status, 201);
      assert.ok(third.call);
      assert.notEqual(third.call!.roomId, first.call!.roomId);
      assert.equal(await countAlerts(harness, vehicle.id), 2);
    });
  });

  it('authenticates WebSocket rooms and relays validated signaling with call status updates', async () => {
    await withHarness({}, async (harness) => {
      const owner = await registerOwner(harness, '9811100505');
      const vehicle = await createVehicle(harness, owner.token);

      const started = await startCall(harness, vehicle.qrToken, 'WsScanner-UA');
      assert.equal(started.res.status, 201);
      const call = started.call!;
      const incoming = await getIncomingCall(harness, owner.token);
      assert.ok(incoming.json.call);
      const ownerToken = incoming.json.call.ownerToken as string;

      const scannerUrl = callSocketUrl(harness, call.roomId, call.scannerToken);
      const ownerUrl = callSocketUrl(harness, call.roomId, ownerToken);

      // Origin and room/token auth are enforced during the upgrade.
      assert.equal(
        await expectUpgradeRejected(harness, scannerUrl, { origin: 'https://evil.example' }),
        403
      );
      assert.equal(
        await expectUpgradeRejected(
          harness,
          callSocketUrl(harness, call.roomId, 'wrong-token'),
          { origin: 'http://localhost:5173' }
        ),
        401
      );
      assert.equal(
        await expectUpgradeRejected(
          harness,
          callSocketUrl(harness, 'missing-room', call.scannerToken),
          { origin: 'http://localhost:5173' }
        ),
        404
      );
      assert.equal(
        await expectUpgradeRejected(
          harness,
          `${harness.baseUrl.replace(/^http/, 'ws')}/ws/other?roomId=${encodeURIComponent(
            call.roomId
          )}&token=${encodeURIComponent(call.scannerToken)}`,
          { origin: 'http://localhost:5173' }
        ),
        404
      );

      const scanner = await connectCallSocket(harness, scannerUrl, {
        origin: 'http://localhost:5173',
      });
      const ownerSocket = await connectCallSocket(harness, ownerUrl);

      const scannerJoined = await scanner.waitForMessage((m) => m.type === 'joined', 2000, 'scanner joined');
      assert.equal(scannerJoined.role, 'scanner');
      assert.equal(scannerJoined.roomId, call.roomId);
      const ownerJoined = await ownerSocket.waitForMessage((m) => m.type === 'joined', 2000, 'owner joined');
      assert.equal(ownerJoined.role, 'owner');

      // A room only permits one socket per role (max two sockets total).
      assert.equal(
        await expectUpgradeRejected(harness, scannerUrl, {
          origin: 'http://localhost:5173',
        }),
        409
      );
      assert.equal(await expectUpgradeRejected(harness, ownerUrl), 409);

      // Invalid frames and role-mismatched events are ignored rather than relayed.
      scanner.ws.send('not valid json');
      scanner.ws.send(JSON.stringify({ type: 'unknown-type' }));
      scanner.ws.send(JSON.stringify({ type: 'call-declined' }));
      scanner.ws.send(JSON.stringify({ type: 'owner-accepted' }));
      await new Promise((resolve) => setTimeout(resolve, 60));
      assert.equal(ownerSocket.messages.length, 0);
      const stillRinging = await harness.instance.db.get<AlertRow>(
        'SELECT * FROM alerts WHERE id = ?',
        call.alertId
      );
      assert.equal(stillRinging?.call_status, 'ringing');

      // Relay offer / answer / ICE / recording-state between the two peers.
      scanner.ws.send(
        JSON.stringify({ type: 'offer', sdp: { type: 'offer', sdp: 'scanner-offer-sdp' } })
      );
      const offer = await ownerSocket.waitForMessage((m) => m.type === 'offer', 2000, 'offer');
      assert.deepEqual(offer.sdp, { type: 'offer', sdp: 'scanner-offer-sdp' });

      ownerSocket.ws.send(
        JSON.stringify({ type: 'answer', sdp: { type: 'answer', sdp: 'owner-answer-sdp' } })
      );
      const answer = await scanner.waitForMessage((m) => m.type === 'answer', 2000, 'answer');
      assert.deepEqual(answer.sdp, { type: 'answer', sdp: 'owner-answer-sdp' });

      scanner.ws.send(
        JSON.stringify({ type: 'ice-candidate', candidate: { candidate: 'candidate:1' } })
      );
      const candidate = await ownerSocket.waitForMessage(
        (m) => m.type === 'ice-candidate',
        2000,
        'ice-candidate'
      );
      assert.deepEqual(candidate.candidate, { candidate: 'candidate:1' });

      ownerSocket.ws.send(JSON.stringify({ type: 'owner-accepted' }));
      const accepted = await scanner.waitForMessage(
        (m) => m.type === 'owner-accepted',
        2000,
        'owner-accepted'
      );
      assert.equal(accepted.type, 'owner-accepted');
      const connectedRow = await harness.instance.db.get<AlertRow>(
        'SELECT * FROM alerts WHERE id = ?',
        call.alertId
      );
      assert.equal(connectedRow?.call_status, 'connected');

      ownerSocket.ws.send(JSON.stringify({ type: 'recording-state', recording: true }));
      const recState = await scanner.waitForMessage(
        (m) => m.type === 'recording-state',
        2000,
        'recording-state'
      );
      assert.equal(recState.recording, true);

      ownerSocket.ws.send(
        JSON.stringify({ type: 'call-ended', reason: 'user_ended' })
      );
      const endedRelay = await scanner.waitForMessage(
        (m) => m.type === 'call-ended',
        2000,
        'call-ended'
      );
      assert.equal(endedRelay.reason, 'user_ended');
      const endedRow = await harness.instance.db.get<AlertRow>(
        'SELECT * FROM alerts WHERE id = ?',
        call.alertId
      );
      assert.equal(endedRow?.call_status, 'ended');
      assert.equal(typeof endedRow?.call_duration_sec, 'number');

      await waitForCondition(
        () => harness.instance.callSignaling.getRoom(call.roomId) === undefined,
        'ended room removal'
      );
      const scannerClosed = await scanner.waitForClose(2000);
      const ownerClosed = await ownerSocket.waitForClose(2000);
      assert.equal(scannerClosed.code, 1000);
      assert.equal(ownerClosed.code, 1000);
      assert.equal((await getIncomingCall(harness, owner.token)).json.call, null);

      // Decline path: owner declines while ringing -> scanner notified, alert declined.
      const secondStart = await startCall(harness, vehicle.qrToken, 'WsScanner-Decline-UA');
      assert.equal(secondStart.res.status, 201);
      const declineCall = secondStart.call!;
      const declineIncoming = await getIncomingCall(harness, owner.token);
      assert.ok(declineIncoming.json.call);
      const declineOwnerToken = declineIncoming.json.call.ownerToken as string;

      const declineScanner = await connectCallSocket(
        harness,
        callSocketUrl(harness, declineCall.roomId, declineCall.scannerToken),
        { origin: 'http://localhost:5173' }
      );
      const declineOwner = await connectCallSocket(
        harness,
        callSocketUrl(harness, declineCall.roomId, declineOwnerToken),
        { origin: 'http://localhost:5173' }
      );
      await declineScanner.waitForMessage((m) => m.type === 'joined');
      await declineOwner.waitForMessage((m) => m.type === 'joined');

      declineOwner.ws.send(JSON.stringify({ type: 'call-declined' }));
      const declined = await declineScanner.waitForMessage(
        (m) => m.type === 'call-declined',
        2000,
        'call-declined'
      );
      assert.equal(declined.type, 'call-declined');
      const declinedRow = await harness.instance.db.get<AlertRow>(
        'SELECT * FROM alerts WHERE id = ?',
        declineCall.alertId
      );
      assert.equal(declinedRow?.call_status, 'declined');
      await waitForCondition(
        () => harness.instance.callSignaling.getRoom(declineCall.roomId) === undefined,
        'declined room removal'
      );
      await declineScanner.waitForClose(2000);
      await declineOwner.waitForClose(2000);
    });
  });

  it('enforces call timers: ring timeout marks missed and max duration ends both sides', async () => {
    await withHarness(
      { ringTimeoutMs: 180, maxCallDurationMs: 500, heartbeatMs: 5000 },
      async (harness) => {
        const owner = await registerOwner(harness, '9811100506');
        const vehicle = await createVehicle(harness, owner.token);

        // 1. Ring timeout: scanner receives call-missed and alert becomes missed.
        const timeoutStart = await startCall(harness, vehicle.qrToken, 'TimeoutScanner-UA');
        assert.equal(timeoutStart.res.status, 201);
        const timeoutCall = timeoutStart.call!;
        const timeoutScanner = await connectCallSocket(
          harness,
          callSocketUrl(harness, timeoutCall.roomId, timeoutCall.scannerToken),
          { origin: 'http://localhost:5173' }
        );
        await timeoutScanner.waitForMessage((m) => m.type === 'joined');
        const missed = await timeoutScanner.waitForMessage(
          (m) => m.type === 'call-missed',
          2000,
          'call-missed'
        );
        assert.equal(missed.reason, 'timeout');
        const missedRow = await harness.instance.db.get<AlertRow>(
          'SELECT * FROM alerts WHERE id = ?',
          timeoutCall.alertId
        );
        assert.equal(missedRow?.call_status, 'missed');
        await waitForCondition(
          () => harness.instance.callSignaling.getRoom(timeoutCall.roomId) === undefined,
          'timed-out room removal'
        );
        await timeoutScanner.waitForClose(2000);
        assert.equal((await getIncomingCall(harness, owner.token)).json.call, null);

        // 2. Max connected duration: both sides receive time_limit and alert ends.
        const durationStart = await startCall(
          harness,
          vehicle.qrToken,
          'DurationScanner-UA'
        );
        assert.equal(durationStart.res.status, 201);
        const durationCall = durationStart.call!;
        const incoming = await getIncomingCall(harness, owner.token);
        assert.ok(incoming.json.call);
        const durationOwnerToken = incoming.json.call.ownerToken as string;

        const durationScanner = await connectCallSocket(
          harness,
          callSocketUrl(harness, durationCall.roomId, durationCall.scannerToken),
          { origin: 'http://localhost:5173' }
        );
        const durationOwner = await connectCallSocket(
          harness,
          callSocketUrl(harness, durationCall.roomId, durationOwnerToken),
          { origin: 'http://localhost:5173' }
        );
        await durationScanner.waitForMessage((m) => m.type === 'joined');
        await durationOwner.waitForMessage((m) => m.type === 'joined');

        durationOwner.ws.send(JSON.stringify({ type: 'owner-accepted' }));
        await durationScanner.waitForMessage((m) => m.type === 'owner-accepted');

        const scannerEnded = await durationScanner.waitForMessage(
          (m) => m.type === 'call-ended',
          2500,
          'scanner time limit'
        );
        const ownerEnded = await durationOwner.waitForMessage(
          (m) => m.type === 'call-ended',
          2500,
          'owner time limit'
        );
        assert.equal(scannerEnded.reason, 'time_limit');
        assert.equal(ownerEnded.reason, 'time_limit');

        const endedRow = await harness.instance.db.get<AlertRow>(
          'SELECT * FROM alerts WHERE id = ?',
          durationCall.alertId
        );
        assert.equal(endedRow?.call_status, 'ended');
        assert.ok(typeof endedRow?.call_duration_sec === 'number');
        assert.ok((endedRow?.call_duration_sec ?? -1) >= 0);
        assert.ok((endedRow?.call_duration_sec ?? 99) <= 1);
        await waitForCondition(
          () => harness.instance.callSignaling.getRoom(durationCall.roomId) === undefined,
          'max-duration room removal'
        );
        await durationScanner.waitForClose(2000);
        await durationOwner.waitForClose(2000);
      }
    );
  });

  it('protects call recordings: owner-only upload, streaming with Range, delete, and expiry cleanup', async () => {
    await withHarness({}, async (harness) => {
      const owner = await registerOwner(harness, '9811100507');
      const stranger = await registerOwner(harness, '9811100508', 'Stranger Owner');
      const vehicle = await createVehicle(harness, owner.token);

      const started = await startCall(harness, vehicle.qrToken, 'RecordingScanner-UA');
      assert.equal(started.res.status, 201);
      const call = started.call!;
      const recordingUrl = `${harness.baseUrl}/api/alerts/${call.alertId}/call-recording`;

      const audioBytes = Buffer.from(
        'RIFF-fake-opus-call-recording-0123456789-ABCDEFGHIJKLMNOPQRSTUVWXYZ',
        'utf8'
      );
      assert.ok(audioBytes.length > 24);

      // Auth and ownership checks on upload, stream, and delete.
      assert.equal(
        (await apiRequest(recordingUrl, { method: 'POST', form: buildRecordingForm(audioBytes) }))
          .res.status,
        401
      );
      assert.equal(
        (
          await apiRequest(recordingUrl, {
            method: 'POST',
            token: stranger.token,
            form: buildRecordingForm(audioBytes),
          })
        ).res.status,
        403
      );
      assert.equal((await apiRequest(recordingUrl)).res.status, 401);
      assert.equal((await apiRequest(recordingUrl, { token: stranger.token })).res.status, 403);
      assert.equal((await apiRequest(recordingUrl, { method: 'DELETE' })).res.status, 401);
      assert.equal(
        (await apiRequest(recordingUrl, { method: 'DELETE', token: stranger.token })).res.status,
        403
      );

      // Invalid MIME, duration, and oversize uploads are rejected without storing data.
      const badMime = await apiRequest(recordingUrl, {
        method: 'POST',
        token: owner.token,
        form: buildRecordingForm(audioBytes, {
          mime: 'audio/wav',
          filename: 'call.wav',
        }),
      });
      assert.equal(badMime.res.status, 400);
      assert.equal(badMime.json.error.code, 'INVALID_AUDIO_TYPE');

      const badDuration = await apiRequest(recordingUrl, {
        method: 'POST',
        token: owner.token,
        form: buildRecordingForm(audioBytes, { durationSec: '181' }),
      });
      assert.equal(badDuration.res.status, 400);
      assert.equal(badDuration.json.error.code, 'VALIDATION_ERROR');

      const oversized = await apiRequest(recordingUrl, {
        method: 'POST',
        token: owner.token,
        form: buildRecordingForm(Buffer.alloc(MAX_CALL_RECORDING_BYTES + 1, 7)),
      });
      assert.equal(oversized.res.status, 413);
      assert.equal(oversized.json.error.code, 'FILE_TOO_LARGE');

      const beforeUpload = await harness.instance.db.get<AlertRow>(
        'SELECT * FROM alerts WHERE id = ?',
        call.alertId
      );
      assert.equal(beforeUpload?.call_recording_data_url, null);

      // Upload with codec parameter in MIME and multipart duration; MIME is normalized.
      const upload = await apiRequest(recordingUrl, {
        method: 'POST',
        token: owner.token,
        form: buildRecordingForm(audioBytes, {
          mime: 'audio/webm;codecs=opus',
          filename: 'call.webm',
          durationSec: '74',
        }),
      });
      assert.equal(upload.res.status, 200);
      assert.equal(upload.json.ok, true);
      assert.equal(upload.json.hasRecording, true);
      assert.equal(upload.json.callDurationSec, 74);
      const expiresMs = Date.parse(upload.json.recordingExpiresAt);
      assert.ok(Number.isFinite(expiresMs));
      const expectedExpiry = Date.now() + CALL_RECORDING_TTL_MS;
      assert.ok(Math.abs(expiresMs - expectedExpiry) < 10_000);

      const storedRow = await harness.instance.db.get<AlertRow>(
        'SELECT * FROM alerts WHERE id = ?',
        call.alertId
      );
      assert.ok(storedRow?.call_recording_data_url?.startsWith('data:audio/webm;base64,'));
      assert.equal(storedRow?.call_recording_mime, 'audio/webm');
      assert.equal(storedRow?.recording_expires_at, upload.json.recordingExpiresAt);
      assert.equal(storedRow?.call_duration_sec, 74);
      const storedBase64 = storedRow!.call_recording_data_url!.split(',')[1]!;
      assert.deepEqual(Buffer.from(storedBase64, 'base64'), audioBytes);

      // Owner inbox exposes only hasRecording/expiry and never the audio payload.
      const inbox = await apiRequest(`${harness.baseUrl}/api/alerts`, {
        token: owner.token,
      });
      assert.equal(inbox.res.status, 200);
      assert.equal(inbox.json.alerts.length, 1);
      assert.equal(inbox.json.alerts[0].hasRecording, true);
      assert.equal(inbox.json.alerts[0].recordingExpiresAt, upload.json.recordingExpiresAt);
      assert.equal(inbox.json.alerts[0].callDurationSec, 74);
      for (const secret of ['data:audio', storedBase64, 'call_recording_data_url']) {
        assert.equal(inbox.text.includes(secret), false, `owner alerts leaked ${secret}`);
      }

      // Full stream returns private cache headers and exact bytes.
      const full = await fetch(recordingUrl, {
        headers: { Authorization: `Bearer ${owner.token}` },
      });
      assert.equal(full.status, 200);
      assert.equal(full.headers.get('content-type'), 'audio/webm');
      assert.equal(full.headers.get('accept-ranges'), 'bytes');
      assert.equal(full.headers.get('cache-control'), 'private, max-age=300');
      assert.equal(full.headers.get('x-content-type-options'), 'nosniff');
      assert.deepEqual(Buffer.from(await full.arrayBuffer()), audioBytes);

      // Byte-range requests return 206 with the exact slice.
      const partial = await fetch(recordingUrl, {
        headers: {
          Authorization: `Bearer ${owner.token}`,
          Range: 'bytes=2-9',
        },
      });
      assert.equal(partial.status, 206);
      assert.equal(partial.headers.get('content-type'), 'audio/webm');
      assert.equal(partial.headers.get('accept-ranges'), 'bytes');
      assert.equal(partial.headers.get('content-range'), `bytes 2-9/${audioBytes.length}`);
      assert.equal(partial.headers.get('content-length'), '8');
      assert.deepEqual(Buffer.from(await partial.arrayBuffer()), audioBytes.subarray(2, 10));

      const suffix = await fetch(recordingUrl, {
        headers: {
          Authorization: `Bearer ${owner.token}`,
          Range: 'bytes=-5',
        },
      });
      assert.equal(suffix.status, 206);
      assert.equal(
        suffix.headers.get('content-range'),
        `bytes ${audioBytes.length - 5}-${audioBytes.length - 1}/${audioBytes.length}`
      );
      assert.deepEqual(
        Buffer.from(await suffix.arrayBuffer()),
        audioBytes.subarray(audioBytes.length - 5)
      );

      const badRange = await fetch(recordingUrl, {
        headers: {
          Authorization: `Bearer ${owner.token}`,
          Range: 'bytes=999999-',
        },
      });
      assert.equal(badRange.status, 416);
      assert.equal(badRange.headers.get('content-range'), `bytes */${audioBytes.length}`);
      assert.equal(
        ((await badRange.json()) as { error: { code: string } }).error.code,
        'RANGE_NOT_SATISFIABLE'
      );

      // Mark call ended before delete to prove status/duration are retained.
      await harness.instance.db.run(
        "UPDATE alerts SET call_status = 'ended' WHERE id = ?",
        call.alertId
      );

      const deleted = await apiRequest(recordingUrl, {
        method: 'DELETE',
        token: owner.token,
      });
      assert.equal(deleted.res.status, 200);
      assert.equal(deleted.json.ok, true);
      assert.equal(deleted.json.hasRecording, false);
      assert.equal(deleted.json.recordingExpiresAt, null);

      const afterDelete = await harness.instance.db.get<AlertRow>(
        'SELECT * FROM alerts WHERE id = ?',
        call.alertId
      );
      assert.equal(afterDelete?.call_recording_data_url, null);
      assert.equal(afterDelete?.call_recording_mime, null);
      assert.equal(afterDelete?.recording_expires_at, null);
      assert.equal(afterDelete?.call_status, 'ended');
      assert.equal(afterDelete?.call_duration_sec, 74);
      assert.equal((await apiRequest(recordingUrl, { token: owner.token })).res.status, 404);
      const inboxAfterDelete = await apiRequest(`${harness.baseUrl}/api/alerts`, {
        token: owner.token,
      });
      assert.equal(inboxAfterDelete.json.alerts[0].hasRecording, false);

      // Expired recording is refused and lazily cleared by the stream endpoint.
      const secondUpload = await apiRequest(recordingUrl, {
        method: 'POST',
        token: owner.token,
        form: buildRecordingForm(audioBytes, { durationSec: '12' }),
      });
      assert.equal(secondUpload.res.status, 200);
      const past = new Date(Date.now() - 60_000).toISOString();
      await harness.instance.db.run(
        'UPDATE alerts SET recording_expires_at = ? WHERE id = ?',
        past,
        call.alertId
      );
      const expiredStream = await apiRequest(recordingUrl, { token: owner.token });
      assert.equal(expiredStream.res.status, 404);
      assert.equal(expiredStream.json.error.code, 'NOT_FOUND');
      const afterLazyPurge = await harness.instance.db.get<AlertRow>(
        'SELECT * FROM alerts WHERE id = ?',
        call.alertId
      );
      assert.equal(afterLazyPurge?.call_recording_data_url, null);
      assert.equal(afterLazyPurge?.call_recording_mime, null);
      assert.equal(afterLazyPurge?.recording_expires_at, null);

      // cleanupExpiredVerificationData clears data even when data_url is already NULL.
      await harness.instance.db.run(
        `UPDATE alerts
         SET call_recording_data_url = NULL,
             call_recording_mime = 'audio/webm',
             recording_expires_at = ?
         WHERE id = ?`,
        past,
        call.alertId
      );
      await cleanupExpiredVerificationData(harness.instance.db, new Date());
      const afterCleanup = await harness.instance.db.get<AlertRow>(
        'SELECT * FROM alerts WHERE id = ?',
        call.alertId
      );
      assert.equal(afterCleanup?.call_recording_data_url, null);
      assert.equal(afterCleanup?.call_recording_mime, null);
      assert.equal(afterCleanup?.recording_expires_at, null);

      // A fresh recording has full cleanup TTL and survives non-expired cleanup.
      const thirdUpload = await apiRequest(recordingUrl, {
        method: 'POST',
        token: owner.token,
        form: buildRecordingForm(audioBytes, { durationSec: '30' }),
      });
      assert.equal(thirdUpload.res.status, 200);
      await cleanupExpiredVerificationData(harness.instance.db, new Date());
      const stillStored = await harness.instance.db.get<AlertRow>(
        'SELECT * FROM alerts WHERE id = ?',
        call.alertId
      );
      assert.ok(stillStored?.call_recording_data_url);
      assert.equal(stillStored?.call_recording_mime, 'audio/webm');
      assert.ok(stillStored?.recording_expires_at);
      assert.ok(Date.parse(stillStored!.recording_expires_at!) > Date.now());
    });
  });
});
