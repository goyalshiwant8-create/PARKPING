import nodemailer from 'nodemailer';
import type { NotificationChannel } from '../../../shared/types.js';
import type { AppConfig } from '../config.js';
import type { AlertRow, Database, UserRow, VehicleRow } from '../db.js';
import { maskPlate } from '../utils/crypto.js';
import { PRESET_REASONS } from '../utils/validate.js';
import { buildAlertPushPayload, isPushConfigured, sendPushToUser } from './push.js';
import { sendTelegramMessage } from './telegram.js';

export interface NotificationDispatchInput {
  db: Database;
  config: AppConfig;
  owner: UserRow;
  vehicle: VehicleRow;
  alert: AlertRow;
}

export type NotificationDispatcher = (
  input: NotificationDispatchInput
) => Promise<NotificationChannel[]>;

function getReasonText(code: AlertRow['reason_code']): string {
  const found = PRESET_REASONS.find((r) => r.code === code);
  return found ? found.label : 'Parking alert';
}

/** Owner-facing anti-fake trust badge for Telegram, Email and Web Push. */
export function getVerificationBadge(
  alert: Pick<AlertRow, 'verification_type' | 'distance_meters'>
): string | null {
  if (alert.verification_type === 'gps_verified') {
    const distance = alert.distance_meters;
    if (distance !== null && distance !== undefined && Number.isFinite(Number(distance))) {
      return `Verified Nearby (${Math.max(0, Math.round(Number(distance)))}m)`;
    }
    return 'Verified Nearby';
  }
  if (alert.verification_type === 'live_camera') {
    return 'Live Camera Verified';
  }
  return null;
}

function escapeHtml(text: string): string {
  return text
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

export const defaultNotificationDispatcher: NotificationDispatcher = async ({
  db,
  config,
  owner,
  vehicle,
  alert,
}) => {
  const channels: NotificationChannel[] = [];
  if (owner.notify_in_app === 1) {
    channels.push('in_app');
  }

  const reasonLabel = getReasonText(alert.reason_code);
  const verificationBadge = getVerificationBadge(alert);
  const replyUrl = `${config.frontendOrigin.replace(/\/$/, '')}/reply?alertId=${encodeURIComponent(
    alert.id
  )}&token=${encodeURIComponent(alert.owner_reply_token)}`;
  const masked = maskPlate(vehicle.plate_number);

  // 0. Phone Web Push (100% free, lock-screen alerts even when the browser is closed).
  // Started first and independently so slow Telegram/SMTP relays never delay it.
  const pushTask =
    isPushConfigured(config) && owner.notify_push === 1
      ? sendPushToUser(
          db,
          config,
          owner.id,
          buildAlertPushPayload({
            alertId: alert.id,
            ownerReplyToken: alert.owner_reply_token,
            reasonLabel,
            publicTag: vehicle.public_tag,
            maskedPlate: masked,
            vehicleLabel: vehicle.vehicle_label,
            message: alert.message,
            scannerHint: alert.scanner_hint,
            verificationBadge,
          })
        ).catch((err) => {
          console.error('[ParkPing] Web Push dispatch failed:', err);
          return null;
        })
      : Promise.resolve(null);

  // 1. Telegram Bot relay (100% free & instant)
  if (config.telegramBotToken && owner.notify_telegram === 1 && owner.telegram_chat_id) {
    // HTML parse mode: every dynamic value must be escaped or Telegram rejects
    // the message with "can't parse entities" (bold/underscores in labels, etc.).
    const lines = [
      `🚗 <b>ParkPing Alert (${escapeHtml(vehicle.public_tag)})</b>`,
      `Vehicle: <b>${escapeHtml(vehicle.vehicle_label)}</b> (${escapeHtml(masked)})`,
      `Reason: ${escapeHtml(reasonLabel)}`,
    ];
    if (verificationBadge) lines.push(`Verification: <b>${escapeHtml(verificationBadge)}</b>`);
    if (alert.message) lines.push(`Note: "${escapeHtml(alert.message)}"`);
    if (alert.scanner_hint) lines.push(`Info: ${escapeHtml(alert.scanner_hint)}`);
    lines.push('', `Quick Reply (no number shared): ${escapeHtml(replyUrl)}`);

    const sent = await sendTelegramMessage(
      config,
      owner.telegram_chat_id,
      lines.join('\n')
    );
    if (sent) channels.push('telegram');
  }

  // 2. Email SMTP relay (fallback or parallel)
  if (config.smtpHost && owner.notify_email === 1 && owner.email) {
    try {
      const transporter = nodemailer.createTransport({
        host: config.smtpHost,
        port: config.smtpPort,
        secure: config.smtpSecure,
        connectionTimeout: 8_000,
        greetingTimeout: 8_000,
        socketTimeout: 10_000,
        auth:
          config.smtpUser && config.smtpPass
            ? { user: config.smtpUser, pass: config.smtpPass }
            : undefined,
      });

      const safeVehicle = escapeHtml(vehicle.vehicle_label);
      const safeReason = escapeHtml(reasonLabel);
      const safeVerification = verificationBadge
        ? `<p><strong>Verification:</strong> ${escapeHtml(verificationBadge)}</p>`
        : '';
      const safeMsg = alert.message ? `<p><strong>Message:</strong> ${escapeHtml(alert.message)}</p>` : '';
      const safeHint = alert.scanner_hint
        ? `<p><strong>Hint:</strong> ${escapeHtml(alert.scanner_hint)}</p>`
        : '';

      const safeSubjectVehicle = vehicle.vehicle_label.replace(/[\r\n]+/g, ' ').trim();
      await transporter.sendMail({
        from: config.smtpFrom,
        to: owner.email,
        subject: `[ParkPing] Urgent parking notice for ${safeSubjectVehicle} (${masked})`,
        text: [
          `ParkPing Alert for ${vehicle.vehicle_label} (${masked})`,
          `Reason: ${reasonLabel}`,
          verificationBadge ? `Verification: ${verificationBadge}` : '',
          alert.message ? `Message: ${alert.message}` : '',
          alert.scanner_hint ? `Hint: ${alert.scanner_hint}` : '',
          `Send a 1-tap reply (your contact stays hidden): ${replyUrl}`,
        ]
          .filter(Boolean)
          .join('\n'),
        html: `
          <div style="font-family: sans-serif; max-width: 520px; margin: 0 auto;">
            <h2>ParkPing Parking Alert</h2>
            <p><strong>Vehicle:</strong> ${safeVehicle} (${escapeHtml(masked)})</p>
            <p><strong>Reason:</strong> ${safeReason}</p>
            ${safeVerification}
            ${safeMsg}
            ${safeHint}
            <p style="margin-top: 20px;">
              <a href="${escapeHtml(replyUrl)}" style="display:inline-block;background-color:#166534;color:#ffffff;font-weight:700;padding:12px 20px;border-radius:8px;text-decoration:none;">
                Send Quick Reply
              </a>
            </p>
            <p style="font-size: 12px; color: #4b5563; word-break: break-all;">
              Button not working? Open this link:<br />
              <a href="${escapeHtml(replyUrl)}" style="color:#166534;">${escapeHtml(replyUrl)}</a>
            </p>
            <p style="font-size: 12px; color: #6b7280;">Your mobile number and email remain completely private.</p>
          </div>
        `,
      });
      channels.push('email');
    } catch (err) {
      console.error('[ParkPing] Email dispatch failed:', err);
    }
  }

  const pushResult = await pushTask;
  if (pushResult && pushResult.sent > 0) {
    channels.push('push');
  }

  return channels;
};
