import crypto from 'node:crypto';
import * as webpush from 'web-push';
import type { AppConfig } from '../config.js';
import type { Database, PushSubscriptionRow } from '../db.js';

/**
 * Indirection over the web-push network call so tests can stub delivery
 * without contacting real push services. Not exposed over HTTP.
 */
export const pushTransport = {
  sendNotification: webpush.sendNotification,
};

/**
 * 100% free Web Push delivery via the standard Push API + VAPID.
 * Uses the browser's built-in push service (FCM / Mozilla / Apple) so there is
 * no per-message cost. Every payload is end-to-end encrypted by web-push.
 */

export interface PushPayload {
  title: string;
  body: string;
  url: string;
  tag: string;
}

export interface PushSendResult {
  sent: number;
  failed: number;
  removed: number;
}

export interface SavePushSubscriptionInput {
  endpoint: string;
  p256dh: string;
  auth: string;
}

export const TEST_PUSH_PAYLOAD: PushPayload = {
  title: 'ParkPing test notification',
  body: 'Push alerts are working! You will get instant lock-screen alerts when someone scans your parking QR.',
  url: '/dashboard',
  tag: 'parkping-test',
};

export function isPushConfigured(
  config: Pick<AppConfig, 'vapidPublicKey' | 'vapidPrivateKey'>
): boolean {
  return Boolean(config.vapidPublicKey && config.vapidPrivateKey);
}

export function getVapidSubject(config: Pick<AppConfig, 'vapidSubject'>): string {
  return config.vapidSubject.trim() || 'mailto:alerts@parkping.local';
}

export async function savePushSubscription(
  db: Database,
  userId: string,
  input: SavePushSubscriptionInput,
  userAgent: string | null
): Promise<PushSubscriptionRow> {
  const now = new Date().toISOString();
  await db.run(
    `INSERT INTO push_subscriptions (id, user_id, endpoint, p256dh, auth, user_agent, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(endpoint) DO UPDATE SET
       user_id = excluded.user_id,
       p256dh = excluded.p256dh,
       auth = excluded.auth,
       user_agent = excluded.user_agent,
       created_at = excluded.created_at`,
    crypto.randomUUID(),
    userId,
    input.endpoint,
    input.p256dh,
    input.auth,
    userAgent ? userAgent.slice(0, 300) : null,
    now
  );

  const saved = await db.get<PushSubscriptionRow>(
    'SELECT * FROM push_subscriptions WHERE endpoint = ?',
    input.endpoint
  );
  if (!saved) throw new Error('Could not load saved push subscription');
  return saved;
}

export async function deletePushSubscriptions(
  db: Database,
  userId: string,
  endpoint?: string
): Promise<number> {
  if (endpoint) {
    const result = await db.run(
      'DELETE FROM push_subscriptions WHERE user_id = ? AND endpoint = ?',
      userId,
      endpoint
    );
    return result.changes;
  }
  const result = await db.run('DELETE FROM push_subscriptions WHERE user_id = ?', userId);
  return result.changes;
}

export async function listPushSubscriptions(
  db: Database,
  userId: string
): Promise<PushSubscriptionRow[]> {
  return db.all<PushSubscriptionRow>(
    'SELECT * FROM push_subscriptions WHERE user_id = ? ORDER BY created_at ASC',
    userId
  );
}

function isGoneSubscriptionError(err: unknown): boolean {
  const statusCode = (err as { statusCode?: unknown } | null)?.statusCode;
  return statusCode === 404 || statusCode === 410;
}

/**
 * Sends a Web Push payload to every saved device for a user.
 * Expired / unregistered subscriptions (push service 404 or 410) are deleted
 * automatically so they never accumulate. Never throws for per-device failure.
 */
export async function sendPushToUser(
  db: Database,
  config: AppConfig,
  userId: string,
  payload: PushPayload
): Promise<PushSendResult> {
  const result: PushSendResult = { sent: 0, failed: 0, removed: 0 };
  if (!isPushConfigured(config)) return result;

  const subscriptions = await listPushSubscriptions(db, userId);
  if (subscriptions.length === 0) return result;

  const vapidDetails = {
    subject: getVapidSubject(config),
    publicKey: config.vapidPublicKey!,
    privateKey: config.vapidPrivateKey!,
  };
  const serializedPayload = JSON.stringify(payload);

  await Promise.all(
    subscriptions.map(async (row) => {
      try {
        await pushTransport.sendNotification(
          {
            endpoint: row.endpoint,
            keys: { p256dh: row.p256dh, auth: row.auth },
          },
          serializedPayload,
          {
            vapidDetails,
            TTL: 60 * 60 * 24,
            urgency: 'high',
            timeout: 5_000,
          }
        );
        result.sent += 1;
      } catch (err) {
        if (isGoneSubscriptionError(err)) {
          try {
            const deleted = await db.run(
              'DELETE FROM push_subscriptions WHERE id = ? AND user_id = ?',
              row.id,
              userId
            );
            result.removed += deleted.changes;
          } catch (deleteErr) {
            console.error('[ParkPing] Failed to prune expired push subscription:', deleteErr);
          }
          return;
        }

        result.failed += 1;
        const statusCode = (err as { statusCode?: unknown } | null)?.statusCode;
        console.error(
          `[ParkPing] Web Push delivery failed${typeof statusCode === 'number' ? ` (${statusCode})` : ''}:`,
          err instanceof Error ? err.message : err
        );
      }
    })
  );

  return result;
}

export interface AlertPushPayloadInput {
  alertId: string;
  ownerReplyToken: string;
  reasonLabel: string;
  publicTag: string;
  maskedPlate: string;
  vehicleLabel: string;
  message: string | null;
  scannerHint: string | null;
  verificationBadge?: string | null;
}

export function buildAlertPushPayload(input: AlertPushPayloadInput): PushPayload {
  const lines = [`${input.reasonLabel} · ${input.publicTag} (${input.maskedPlate})`];
  if (input.verificationBadge) lines.push(input.verificationBadge);
  if (input.message) lines.push(`"${input.message}"`);
  if (input.scannerHint) lines.push(`Near: ${input.scannerHint}`);

  return {
    title: `🚗 ParkPing Alert — ${input.vehicleLabel}`,
    body: lines.join('\n'),
    url: `/reply?alertId=${encodeURIComponent(input.alertId)}&token=${encodeURIComponent(
      input.ownerReplyToken
    )}`,
    tag: `parkping-alert-${input.alertId}`,
  };
}

export interface CallPushPayloadInput {
  roomId: string;
  ownerToken: string;
  alertId: string;
  vehicleLabel: string;
}

export function buildCallPushPayload(input: CallPushPayloadInput): PushPayload {
  return {
    title: '📞 Incoming ParkPing Call',
    body: `${input.vehicleLabel} — Tap to Answer or Decline`,
    url: `/dashboard?tab=alerts&incomingCall=${encodeURIComponent(
      input.roomId
    )}&callToken=${encodeURIComponent(input.ownerToken)}&alertId=${encodeURIComponent(
      input.alertId
    )}`,
    tag: `parkping-call-${input.alertId}`,
  };
}
