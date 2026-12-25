import nodemailer from 'nodemailer';
import type { AppConfig } from '../config.js';
import type { SupportReportRow } from '../db.js';
import { sendTelegramMessage } from './telegram.js';

export const SUPPORT_CATEGORY_LABELS: Record<SupportReportRow['category'], string> = {
  bug: 'Bug / Error',
  qr_issue: 'QR / Scan issue',
  notifications: 'Push / Telegram / Email',
  account: 'Account / Login',
  other: 'Other',
};

/**
 * Escapes a string for safe interpolation into HTML (email bodies and
 * Telegram parse_mode=HTML messages).
 */
export function escapeSupportHtml(text: string): string {
  return text
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

/** Strips CR/LF and control characters so a value is safe in an email header. */
export function sanitizeSupportHeader(value: string): string {
  return value
    .replace(/[\r\n]+/g, ' ')
    .replace(/[\u0000-\u001f\u007f]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function validReplyTo(email: string | null | undefined): string | undefined {
  if (!email) return undefined;
  const trimmed = email.trim();
  if (!trimmed || trimmed.length > 254) return undefined;
  if (/[\r\n\u0000-\u001f\u007f]/.test(trimmed)) return undefined;
  if (!/^[^\s@<>()[\],;:"]+@[^\s@<>()[\],;:"]+\.[^\s@<>()[\],;:"]+$/.test(trimmed)) {
    return undefined;
  }
  return trimmed;
}

function categoryLabel(report: SupportReportRow): string {
  return SUPPORT_CATEGORY_LABELS[report.category] ?? 'Other';
}

export function buildSupportEmailPayload(
  config: AppConfig,
  report: SupportReportRow
): {
  to: string;
  subject: string;
  text: string;
  html: string;
  replyTo?: string;
} | null {
  const recipient = (config.supportEmail || config.smtpUser || '').trim();
  if (!recipient) return null;

  const label = categoryLabel(report);
  const safeLabel = escapeSupportHtml(label);
  const safeName = escapeSupportHtml(report.user_name);
  const safeEmail = escapeSupportHtml(report.user_email || 'Not provided');
  const safeSubject = escapeSupportHtml(report.subject);
  const safeMessage = escapeSupportHtml(report.message).replace(/\r\n|\r|\n/g, '<br />');
  const safePageUrl = escapeSupportHtml(report.page_url || 'Not provided');
  const safeUserAgent = escapeSupportHtml(report.user_agent || 'Unknown');
  const safeReportId = escapeSupportHtml(report.id);
  const safeCreatedAt = escapeSupportHtml(report.created_at);

  const headerSubject = sanitizeSupportHeader(
    `[ParkPing Support] ${report.subject} (${label})`
  );
  const replyTo = validReplyTo(report.user_email);

  const text = [
    'New ParkPing support report',
    `Report ID: ${report.id}`,
    `Category: ${label}`,
    `From: ${report.user_name}`,
    `Account email: ${report.user_email || 'Not provided'}`,
    `Subject: ${report.subject}`,
    '',
    report.message,
    '',
    `Page URL: ${report.page_url || 'Not provided'}`,
    `User agent: ${report.user_agent || 'Unknown'}`,
    `Created at: ${report.created_at}`,
  ].join('\n');

  const html = `
    <div style="font-family: sans-serif; max-width: 600px; margin: 0 auto;">
      <h2 style="margin-bottom: 8px;">New ParkPing Support Report</h2>
      <p style="font-size: 12px; color: #6b7280; margin-top: 0;">
        Ticket: <code>${safeReportId}</code> &middot; ${safeCreatedAt}
      </p>
      <table style="width: 100%; border-collapse: collapse; margin: 16px 0;">
        <tr>
          <td style="padding: 6px 0; font-weight: 700; width: 120px;">From</td>
          <td style="padding: 6px 0;">${safeName}</td>
        </tr>
        <tr>
          <td style="padding: 6px 0; font-weight: 700;">Account email</td>
          <td style="padding: 6px 0;">${safeEmail}</td>
        </tr>
        <tr>
          <td style="padding: 6px 0; font-weight: 700;">Category</td>
          <td style="padding: 6px 0;">${safeLabel}</td>
        </tr>
        <tr>
          <td style="padding: 6px 0; font-weight: 700;">Subject</td>
          <td style="padding: 6px 0;">${safeSubject}</td>
        </tr>
      </table>
      <h3 style="margin-bottom: 6px;">Message</h3>
      <p style="white-space: normal; line-height: 1.55; background: #f8f7f2; border-radius: 10px; padding: 12px 14px;">${safeMessage}</p>
      <h3 style="margin-bottom: 6px;">Context</h3>
      <p style="font-size: 12px; color: #4b5563; line-height: 1.6; word-break: break-all;">
        <strong>Page URL:</strong> ${safePageUrl}<br />
        <strong>User agent:</strong> ${safeUserAgent}<br />
        <strong>Report ID:</strong> ${safeReportId}
      </p>
      <p style="font-size: 12px; color: #6b7280;">
        Reply to this email to respond directly to ${safeName} (if their account email is valid).
      </p>
    </div>
  `;

  return {
    to: recipient,
    subject: headerSubject,
    text,
    html,
    ...(replyTo ? { replyTo } : {}),
  };
}

export function buildSupportTelegramHtml(report: SupportReportRow): string {
  const lines = [
    '🛟 <b>New ParkPing Support Report</b>',
    `<b>Ticket:</b> <code>${escapeSupportHtml(report.id)}</code>`,
    `<b>From:</b> ${escapeSupportHtml(report.user_name)}`,
    `<b>Email:</b> ${escapeSupportHtml(report.user_email || 'Not provided')}`,
    `<b>Category:</b> ${escapeSupportHtml(categoryLabel(report))}`,
    `<b>Subject:</b> ${escapeSupportHtml(report.subject)}`,
    '',
    `<b>Message:</b>\n${escapeSupportHtml(report.message)}`,
    '',
    `<b>Page URL:</b> ${escapeSupportHtml(report.page_url || 'Not provided')}`,
    `<b>Device:</b> ${escapeSupportHtml(report.user_agent || 'Unknown')}`,
    `<b>Time:</b> ${escapeSupportHtml(report.created_at)}`,
  ];
  return lines.join('\n');
}

export async function sendSupportReportEmail(
  config: AppConfig,
  report: SupportReportRow
): Promise<boolean> {
  if (!config.smtpHost) return false;
  const payload = buildSupportEmailPayload(config, report);
  if (!payload) return false;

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

    await transporter.sendMail({
      from: config.smtpFrom,
      to: payload.to,
      subject: payload.subject,
      text: payload.text,
      html: payload.html,
      ...(payload.replyTo ? { replyTo: payload.replyTo } : {}),
    });
    return true;
  } catch (err) {
    console.error('[ParkPing] Support email dispatch failed:', err);
    return false;
  }
}

export async function sendSupportReportTelegram(
  config: AppConfig,
  report: SupportReportRow
): Promise<boolean> {
  if (!config.telegramBotToken || !config.adminTelegramChatId) return false;
  return sendTelegramMessage(config, config.adminTelegramChatId, buildSupportTelegramHtml(report));
}

/**
 * Dispatches email and Telegram notifications independently so a stalled SMTP
 * relay can never delay the instant Telegram alert. Never rejects.
 */
export async function dispatchSupportReportNotifications(
  config: AppConfig,
  report: SupportReportRow
): Promise<void> {
  await Promise.allSettled([
    sendSupportReportEmail(config, report),
    sendSupportReportTelegram(config, report),
  ]);
}
