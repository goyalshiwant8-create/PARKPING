import nodemailer from 'nodemailer';
import type { AppConfig } from '../config.js';
import type { SupportReportRow } from '../db.js';
import { parseImageDataUrl } from '../utils/image.js';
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
  attachments?: Array<{ filename: string; content: Buffer; contentType: string }>;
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

  const parsedScreenshot = report.screenshot_data_url
    ? parseImageDataUrl(report.screenshot_data_url)
    : null;
  const attachments = parsedScreenshot
    ? [
        {
          filename: 'screenshot.webp',
          content: parsedScreenshot.buffer,
          contentType: parsedScreenshot.mimeType,
        },
      ]
    : undefined;

  const text = [
    'New ParkPing support report',
    `Report ID: ${report.id}`,
    `Category: ${label}`,
    `From: ${report.user_name}`,
    `Account email: ${report.user_email || 'Not provided'}`,
    `Subject: ${report.subject}`,
    parsedScreenshot ? 'Screenshot: attached (screenshot.webp)' : '',
    '',
    report.message,
    '',
    `Page URL: ${report.page_url || 'Not provided'}`,
    `User agent: ${report.user_agent || 'Unknown'}`,
    `Created at: ${report.created_at}`,
  ]
    .filter((line) => line !== undefined)
    .join('\n');

  const screenshotNoteHtml = parsedScreenshot
    ? '<p style="font-size: 12px; color: #166534; font-weight: 700;">Screenshot attached: screenshot.webp</p>'
    : '';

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
      ${screenshotNoteHtml}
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
    ...(attachments ? { attachments } : {}),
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
      ...(payload.attachments ? { attachments: payload.attachments } : {}),
    });
    return true;
  } catch (err) {
    console.error('[ParkPing] Support email dispatch failed:', err);
    return false;
  }
}

async function sendSupportTelegramPhoto(
  config: AppConfig,
  chatId: string,
  screenshotDataUrl: string,
  caption: string
): Promise<boolean> {
  if (!config.telegramBotToken) return false;
  const parsed = parseImageDataUrl(screenshotDataUrl);
  if (!parsed) return false;

  const form = new FormData();
  form.append('chat_id', chatId);
  form.append('caption', caption.slice(0, 1000));
  form.append(
    'photo',
    new Blob([new Uint8Array(parsed.buffer)], { type: parsed.mimeType }),
    'screenshot.webp'
  );

  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 10_000);
    const res = await fetch(
      `https://api.telegram.org/bot${config.telegramBotToken}/sendPhoto`,
      { method: 'POST', body: form, signal: controller.signal }
    );
    clearTimeout(timer);
    return res.ok;
  } catch (err) {
    console.error('[ParkPing] Support Telegram sendPhoto failed:', err);
    return false;
  }
}

export async function sendSupportReportTelegram(
  config: AppConfig,
  report: SupportReportRow
): Promise<boolean> {
  if (!config.telegramBotToken || !config.adminTelegramChatId) return false;
  const textOk = await sendTelegramMessage(
    config,
    config.adminTelegramChatId,
    buildSupportTelegramHtml(report)
  );
  if (report.screenshot_data_url) {
    const caption = `Screenshot for ticket ${report.id}: ${report.subject}`;
    await sendSupportTelegramPhoto(
      config,
      config.adminTelegramChatId,
      report.screenshot_data_url,
      caption
    );
  }
  return textOk;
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
