import nodemailer from 'nodemailer';
import type { NotificationChannel } from '../../../shared/types.js';
import type { AppConfig } from '../config.js';
import type { AlertRow, UserRow, VehicleRow } from '../db.js';
import { maskPlate } from '../utils/crypto.js';
import { PRESET_REASONS } from '../utils/validate.js';

export interface NotificationDispatchInput {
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

function escapeHtml(text: string): string {
  return text
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');
}

export const defaultNotificationDispatcher: NotificationDispatcher = async ({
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
  const replyUrl = `${config.frontendOrigin.replace(/\/$/, '')}/reply?alertId=${encodeURIComponent(
    alert.id
  )}&token=${encodeURIComponent(alert.owner_reply_token)}`;
  const masked = maskPlate(vehicle.plate_number);

  // 1. Telegram Bot relay (100% free & instant)
  if (config.telegramBotToken && owner.notify_telegram === 1 && owner.telegram_chat_id) {
    const lines = [
      `🚗 *ParkPing Alert (${vehicle.public_tag})*`,
      `Vehicle: *${vehicle.vehicle_label}* (${masked})`,
      `Reason: ${reasonLabel}`,
    ];
    if (alert.message) lines.push(`Note: "${alert.message}"`);
    if (alert.scanner_hint) lines.push(`Info: ${alert.scanner_hint}`);
    lines.push('', `Quick Reply (no number shared): ${replyUrl}`);

    try {
      const resp = await fetch(
        `https://api.telegram.org/bot${config.telegramBotToken}/sendMessage`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            chat_id: owner.telegram_chat_id,
            text: lines.join('\n'),
            parse_mode: 'Markdown',
          }),
        }
      );
      if (resp.ok) {
        channels.push('telegram');
      }
    } catch (err) {
      console.error('[ParkPing] Telegram dispatch failed:', err);
    }
  }

  // 2. Email SMTP relay (fallback or parallel)
  if (config.smtpHost && owner.notify_email === 1 && owner.email) {
    try {
      const transporter = nodemailer.createTransport({
        host: config.smtpHost,
        port: config.smtpPort,
        secure: config.smtpSecure,
        auth:
          config.smtpUser && config.smtpPass
            ? { user: config.smtpUser, pass: config.smtpPass }
            : undefined,
      });

      const safeVehicle = escapeHtml(vehicle.vehicle_label);
      const safeReason = escapeHtml(reasonLabel);
      const safeMsg = alert.message ? `<p><strong>Message:</strong> ${escapeHtml(alert.message)}</p>` : '';
      const safeHint = alert.scanner_hint
        ? `<p><strong>Hint:</strong> ${escapeHtml(alert.scanner_hint)}</p>`
        : '';

      await transporter.sendMail({
        from: config.smtpFrom,
        to: owner.email,
        subject: `[ParkPing] Urgent parking notice for ${vehicle.vehicle_label} (${masked})`,
        text: [
          `ParkPing Alert for ${vehicle.vehicle_label} (${masked})`,
          `Reason: ${reasonLabel}`,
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
            ${safeMsg}
            ${safeHint}
            <p style="margin-top: 20px;">
              <a href="${escapeHtml(replyUrl)}" style="background:#111827;color:#fff;padding:10px 16px;border-radius:6px;text-decoration:none;">
                Send Quick Reply
              </a>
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

  return channels;
};
