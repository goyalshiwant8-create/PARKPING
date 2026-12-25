import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { createApp, type AppInstance } from '../src/app.js';
import { loadConfig } from '../src/config.js';
import type { SupportReportRow, UserRow } from '../src/db.js';
import {
  buildSupportEmailPayload,
  buildSupportTelegramHtml,
} from '../src/services/support.js';

interface SupportHarness {
  instance: AppInstance;
  baseUrl: string;
  tempDir: string;
  close: () => Promise<void>;
}

async function createSupportHarness(): Promise<SupportHarness> {
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'parkping-support-test-'));
  const instance = createApp({
    configOverrides: {
      databaseUrl: null,
      dbPath: path.join(tempDir, 'support.sqlite'),
      uploadDir: path.join(tempDir, 'uploads'),
      sessionSecret: 'support-test-secret-key',
      frontendOrigin: 'http://localhost:5173',
      smtpHost: null,
      smtpUser: null,
      smtpPass: null,
      supportEmail: null,
      telegramBotToken: null,
      adminTelegramChatId: null,
    },
    notificationDispatcher: async () => ['in_app'],
  });

  const server = instance.app.listen(0, '127.0.0.1');
  await new Promise<void>((resolve) => server.once('listening', () => resolve()));
  const address = server.address() as AddressInfo;
  const baseUrl = `http://127.0.0.1:${address.port}`;

  return {
    instance,
    baseUrl,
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

async function withHarness(fn: (harness: SupportHarness) => Promise<void>): Promise<void> {
  const harness = await createSupportHarness();
  try {
    await fn(harness);
  } finally {
    await harness.close();
  }
}

async function registerUser(
  harness: SupportHarness,
  suffix: string
): Promise<{ token: string; user: UserRow }> {
  const response = await fetch(`${harness.baseUrl}/api/auth/register`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      name: 'Real Reporter',
      phone: `900000${suffix.padStart(4, '0')}`,
      password: 'pin1234',
      email: `reporter-${suffix}@example.com`,
    }),
  });
  assert.equal(response.status, 201);
  const json = (await response.json()) as { token: string; user: { id: string } };
  const user = await harness.instance.db.get<UserRow>(
    'SELECT * FROM users WHERE id = ?',
    json.user.id
  );
  assert.ok(user, 'registered user should exist in the database');
  return { token: json.token, user };
}

function submitReport(
  baseUrl: string,
  token: string | null,
  body: unknown,
  headers: Record<string, string> = {}
): Promise<Response> {
  const requestHeaders: Record<string, string> = {
    'Content-Type': 'application/json',
    'User-Agent': 'ParkPingSupportTest/1.0',
    ...headers,
  };
  if (token) requestHeaders.Authorization = `Bearer ${token}`;
  return fetch(`${baseUrl}/api/support`, {
    method: 'POST',
    headers: requestHeaders,
    body: JSON.stringify(body),
  });
}

const VALID_REPORT = {
  category: 'bug',
  subject: 'Settings page glitch',
  message: 'The save button did not respond when I changed my email settings.',
  pageUrl: 'https://parkping.example/settings',
};

describe('ParkPing Support Reports API', () => {
  it('requires authentication (401) for guests', async () => {
    await withHarness(async (harness) => {
      const res = await submitReport(harness.baseUrl, null, VALID_REPORT);
      assert.equal(res.status, 401);
      const json = (await res.json()) as { error: { code: string; message: string } };
      assert.equal(json.error.code, 'UNAUTHORIZED');

      const badToken = await submitReport(harness.baseUrl, 'not-a-real-token', VALID_REPORT);
      assert.equal(badToken.status, 401);

      const row = await harness.instance.db.get<{ count: number }>(
        'SELECT COUNT(*) AS count FROM support_reports'
      );
      assert.equal(Number(row?.count ?? 0), 0);
    });
  });

  it('stores a report for the authenticated DB user and ignores spoofed identity fields', async () => {
    await withHarness(async (harness) => {
      const { token, user } = await registerUser(harness, '1');

      const res = await submitReport(harness.baseUrl, token, {
        category: 'qr_issue',
        subject: '  QR sticker will not scan  ',
        message: '  The camera opens the scan page but it never shows my car.  ',
        pageUrl: 'https://parkping.example/settings',
        email: 'spoofed@evil.example',
        userEmail: 'spoofed@evil.example',
        userId: 'attacker-user-id',
        userName: 'Spoofed Name',
      });
      assert.equal(res.status, 201);
      const body = (await res.json()) as {
        reportId: string;
        status: string;
        createdAt: string;
      };
      assert.equal(body.status, 'received');
      assert.ok(body.reportId);
      assert.ok(!Number.isNaN(Date.parse(body.createdAt)));

      const row = await harness.instance.db.get<SupportReportRow>(
        'SELECT * FROM support_reports WHERE id = ?',
        body.reportId
      );
      assert.ok(row);
      assert.equal(row.user_id, user.id);
      assert.equal(row.user_name, 'Real Reporter');
      assert.equal(row.user_email, 'reporter-1@example.com');
      assert.notEqual(row.user_email, 'spoofed@evil.example');
      assert.equal(row.category, 'qr_issue');
      assert.equal(row.subject, 'QR sticker will not scan');
      assert.equal(
        row.message,
        'The camera opens the scan page but it never shows my car.'
      );
      assert.equal(row.page_url, 'https://parkping.example/settings');
      assert.equal(row.user_agent, 'ParkPingSupportTest/1.0');
      assert.equal(row.status, 'open');
      assert.equal(row.created_at, body.createdAt);
    });
  });

  it('returns 429 after the hourly per-user rate limit is exceeded', async () => {
    await withHarness(async (harness) => {
      const { token, user } = await registerUser(harness, '2');

      for (let attempt = 1; attempt <= 5; attempt += 1) {
        const res = await submitReport(harness.baseUrl, token, {
          ...VALID_REPORT,
          subject: `Rate limit test ${attempt}`,
        });
        assert.equal(res.status, 201, `attempt ${attempt} should be accepted`);
      }

      const limited = await submitReport(harness.baseUrl, token, {
        ...VALID_REPORT,
        subject: 'Rate limit test 6',
      });
      assert.equal(limited.status, 429);
      const retryAfter = limited.headers.get('retry-after');
      assert.ok(retryAfter);
      const json = (await limited.json()) as {
        error: { code: string; message: string; details?: { retryAfterSeconds?: number } };
      };
      assert.equal(json.error.code, 'RATE_LIMITED');
      assert.ok(json.error.message.length > 0);
      assert.ok((json.error.details?.retryAfterSeconds ?? 0) > 0);

      const storedCount = await harness.instance.db.get<{ count: number }>(
        'SELECT COUNT(*) AS count FROM support_reports WHERE user_id = ?',
        user.id
      );
      assert.equal(Number(storedCount?.count ?? 0), 5);

      // The limit is per user, so another account can still submit a report.
      const second = await registerUser(harness, '3');
      const otherRes = await submitReport(harness.baseUrl, second.token, VALID_REPORT);
      assert.equal(otherRes.status, 201);
    });
  });

  it('rejects invalid or too-short report inputs with 400', async () => {
    await withHarness(async (harness) => {
      const { token } = await registerUser(harness, '4');

      const invalidPayloads: unknown[] = [
        { category: 'bug', subject: 'Valid subject', message: '' },
        { category: 'bug', subject: 'Valid subject', message: 'too short' },
        {
          category: 'bug',
          subject: 'ab',
          message: 'This message is long enough to be valid.',
        },
        {
          category: 'spam',
          subject: 'Valid subject',
          message: 'This message is long enough to be valid.',
        },
        {
          category: 'bug',
          subject: 'Valid subject',
          message: 'This message is long enough to be valid.',
          pageUrl: `https://parkping.example/${'a'.repeat(300)}`,
        },
      ];

      for (const payload of invalidPayloads) {
        const res = await submitReport(harness.baseUrl, token, payload);
        assert.equal(res.status, 400);
        const json = (await res.json()) as { error: { code: string } };
        assert.equal(json.error.code, 'VALIDATION_ERROR');
      }

      const storedCount = await harness.instance.db.get<{ count: number }>(
        'SELECT COUNT(*) AS count FROM support_reports'
      );
      assert.equal(Number(storedCount?.count ?? 0), 0);
    });
  });

  it('escapes user fields in email and Telegram HTML and sanitizes headers', () => {
    const config = loadConfig({ supportEmail: 'owner@example.com' });
    const report: SupportReportRow = {
      id: '11111111-1111-1111-1111-111111111111',
      user_id: 'user-1',
      user_name: 'Mallory <script>alert(1)</script>',
      user_email: 'mallory@example.com',
      category: 'other',
      subject: 'Bad <b>subject</b>\r\nBcc: evil@example.com',
      message: 'Line 1 <img src=x onerror=alert(1)>\nLine 2 & "quoted" \'single\'',
      page_url: 'https://parkping.example/x?q="><script>alert(2)</script>',
      user_agent: 'Evil <agent>',
      screenshot_data_url: null,
      status: 'open',
      created_at: '2026-01-01T00:00:00.000Z',
    };

    const email = buildSupportEmailPayload(config, report);
    assert.ok(email);
    assert.equal(email.to, 'owner@example.com');
    assert.equal(email.replyTo, 'mallory@example.com');
    assert.equal(/[\r\n]/.test(email.subject), false);
    assert.equal(email.html.includes('<script>'), false);
    assert.equal(email.html.includes('<img src=x'), false);
    assert.ok(email.html.includes('&lt;script&gt;'));
    assert.ok(email.html.includes('&lt;img src=x onerror=alert(1)&gt;'));

    const telegram = buildSupportTelegramHtml(report);
    assert.equal(telegram.includes('<script>'), false);
    assert.equal(telegram.includes('<b>subject</b>'), false);
    assert.equal(telegram.includes('<img src=x'), false);
    assert.ok(telegram.includes('&lt;script&gt;'));
    assert.ok(telegram.includes('&lt;b&gt;subject&lt;/b&gt;'));

    const injectedEmail = buildSupportEmailPayload(config, {
      ...report,
      user_email: 'evil@example.com\r\nBcc: victim@example.com',
    });
    assert.ok(injectedEmail);
    assert.equal(injectedEmail.replyTo, undefined);
  });

  it('accepts an optional screenshot via multipart upload, sanitizes to WebP, attaches in email, and rejects non-images', async () => {
    await withHarness(async (harness) => {
      const { token } = await registerUser(harness, '5');

      const badForm = new FormData();
      badForm.append('category', 'bug');
      badForm.append('subject', 'Bad upload test');
      badForm.append('message', 'Trying to attach a non-image text file as a screenshot.');
      badForm.append('screenshot', new Blob(['not an image'], { type: 'text/plain' }), 'notes.txt');
      const badRes = await fetch(`${harness.baseUrl}/api/support`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}` },
        body: badForm,
      });
      assert.equal(badRes.status, 400);

      // Minimal valid 1x1 PNG
      const pngBytes = Buffer.from(
        'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
        'base64'
      );
      const okForm = new FormData();
      okForm.append('category', 'bug');
      okForm.append('subject', 'Screenshot upload test');
      okForm.append('message', 'Attaching a screenshot showing the UI glitch clearly.');
      okForm.append('screenshot', new Blob([pngBytes], { type: 'image/png' }), 'error.png');

      const okRes = await fetch(`${harness.baseUrl}/api/support`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}` },
        body: okForm,
      });
      assert.equal(okRes.status, 201);
      const body = (await okRes.json()) as {
        reportId: string;
        status: string;
        hasScreenshot: boolean;
      };
      assert.equal(body.status, 'received');
      assert.equal(body.hasScreenshot, true);

      const row = await harness.instance.db.get<SupportReportRow>(
        'SELECT * FROM support_reports WHERE id = ?',
        body.reportId
      );
      assert.ok(row?.screenshot_data_url?.startsWith('data:image/webp;base64,'));

      const config = loadConfig({ supportEmail: 'owner@example.com' });
      const email = buildSupportEmailPayload(config, row!);
      assert.ok(email?.attachments?.length === 1);
      assert.equal(email!.attachments![0]!.filename, 'screenshot.webp');
      assert.equal(email!.attachments![0]!.contentType, 'image/webp');
    });
  });
});
