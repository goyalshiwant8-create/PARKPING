import type { DatabaseSync } from 'node:sqlite';
import type { AppConfig } from '../config.js';

let cachedBot: { token: string; username: string } | null = null;

function normalizeUsername(username: string | null | undefined): string | null {
  if (!username) return null;
  const cleaned = username.trim().replace(/^@+/, '');
  return cleaned || null;
}

/**
 * Resolves the Telegram bot username from config, or discovers it through
 * Telegram's getMe endpoint when only TELEGRAM_BOT_TOKEN is configured.
 * Returns null when Telegram is not configured or unreachable.
 */
export async function resolveTelegramBotUsername(config: AppConfig): Promise<string | null> {
  const configured = normalizeUsername(config.telegramBotUsername);
  if (configured) return configured;
  if (!config.telegramBotToken) return null;

  if (cachedBot && cachedBot.token === config.telegramBotToken) {
    return cachedBot.username;
  }

  try {
    const resp = await fetch(
      `https://api.telegram.org/bot${config.telegramBotToken}/getMe`,
      { signal: AbortSignal.timeout(8000) }
    );
    if (!resp.ok) {
      console.error(`[ParkPing] Telegram getMe failed with status ${resp.status}`);
      return null;
    }

    const data = (await resp.json()) as { ok?: boolean; result?: { username?: string } };
    const username = normalizeUsername(data.ok ? data.result?.username : null);
    if (username) {
      cachedBot = { token: config.telegramBotToken, username };
    }
    return username;
  } catch (err) {
    console.error('[ParkPing] Telegram getMe request failed:', err);
    return null;
  }
}

/** Sends an HTML-formatted Telegram message. Never throws. */
export async function sendTelegramMessage(
  config: AppConfig,
  chatId: string,
  html: string
): Promise<boolean> {
  if (!config.telegramBotToken) return false;

  try {
    const resp = await fetch(
      `https://api.telegram.org/bot${config.telegramBotToken}/sendMessage`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          chat_id: chatId,
          text: html,
          parse_mode: 'HTML',
          disable_web_page_preview: true,
        }),
        signal: AbortSignal.timeout(8000),
      }
    );

    if (!resp.ok) {
      const detail = await resp.text().catch(() => '');
      console.error(
        `[ParkPing] Telegram sendMessage failed (${resp.status}):`,
        detail.slice(0, 300)
      );
      return false;
    }

    return true;
  } catch (err) {
    console.error('[ParkPing] Telegram sendMessage request failed:', err);
    return false;
  }
}

export interface TelegramUpdatePayload {
  update_id?: number;
  message?: {
    text?: string;
    chat?: { id?: number | string };
    reply_to_message?: { text?: string };
  };
}

/**
 * Processes an incoming Telegram update:
 * 1) `/start LINK-XXXX` — links the owner's Telegram chat.
 * 2) Direct reply to an alert message (or plain message when an alert is waiting)
 *    — saves the owner's reply in SQLite so the scanner sees it live.
 */
export async function processTelegramUpdate(
  db: DatabaseSync,
  config: AppConfig,
  body: TelegramUpdatePayload
): Promise<boolean> {
  const text = body?.message?.text?.trim();
  const chatId = body?.message?.chat?.id;
  if (!text || chatId === undefined || chatId === null || chatId === '') {
    return false;
  }

  const chatIdStr = String(chatId);

  // 1) Handle /start LINK-XXXX
  const startMatch = /^\/start(?:@\w+)?(?:\s+(LINK-[A-F0-9]+))?(?:\s|$)/i.exec(text);
  if (startMatch) {
    const rawCode = startMatch[1];
    if (!rawCode) {
      return false;
    }

    const linkCode = rawCode.toUpperCase();
    const row = db
      .prepare('SELECT user_id, expires_at FROM telegram_link_codes WHERE code = ?')
      .get(linkCode) as { user_id: string; expires_at: string } | undefined;

    if (!row || new Date(row.expires_at).getTime() <= Date.now()) {
      await sendTelegramMessage(
        config,
        chatIdStr,
        '⚠️ This link code is invalid or expired. Generate a fresh code in ParkPing → Settings.'
      );
      return false;
    }

    // A Telegram chat can only receive alerts for one ParkPing account at a time.
    db.prepare(
      'UPDATE users SET telegram_chat_id = NULL, notify_telegram = 0 WHERE telegram_chat_id = ? AND id != ?'
    ).run(chatIdStr, row.user_id);
    db.prepare(
      'UPDATE users SET telegram_chat_id = ?, notify_telegram = 1 WHERE id = ?'
    ).run(chatIdStr, row.user_id);
    db.prepare('DELETE FROM telegram_link_codes WHERE code = ?').run(linkCode);

    await sendTelegramMessage(
      config,
      chatIdStr,
      '✅ <b>ParkPing connected!</b>\nYou will now receive private parking alerts here.\n\n<i>Tip: Reply directly to any alert message and the scanner will see your reply live!</i>'
    );
    return true;
  }

  // Ignore other slash commands
  if (text.startsWith('/')) {
    return false;
  }

  // 2) Handle owner's direct reply in Telegram
  const owner = db
    .prepare('SELECT id FROM users WHERE telegram_chat_id = ? LIMIT 1')
    .get(chatIdStr) as { id: string } | undefined;

  if (!owner) {
    return false;
  }

  const replyText = text.slice(0, 240);
  const quotedText = body?.message?.reply_to_message?.text ?? '';
  const alertIdMatch = /alertId=([0-9a-f-]{36})/i.exec(quotedText);

  let targetAlertId: string | null = null;
  if (alertIdMatch?.[1]) {
    const found = db
      .prepare(
        `SELECT a.id FROM alerts a
         JOIN vehicles v ON v.id = a.vehicle_id
         WHERE a.id = ? AND v.user_id = ? LIMIT 1`
      )
      .get(alertIdMatch[1], owner.id) as { id: string } | undefined;
    if (found) targetAlertId = found.id;
  }

  // Fallback: if the owner sent a normal message without quoting, attach it to their
  // most recent unreplied alert so replying in Telegram always feels effortless.
  if (!targetAlertId) {
    const latest = db
      .prepare(
        `SELECT a.id FROM alerts a
         JOIN vehicles v ON v.id = a.vehicle_id
         WHERE v.user_id = ? AND a.status != 'replied'
         ORDER BY a.created_at DESC LIMIT 1`
      )
      .get(owner.id) as { id: string } | undefined;
    if (latest) targetAlertId = latest.id;
  }

  if (!targetAlertId) {
    return false;
  }

  const now = new Date().toISOString();
  db.prepare(
    `UPDATE alerts
     SET status = 'replied', quick_reply_code = 'custom', owner_reply_text = ?, replied_at = ?
     WHERE id = ?`
  ).run(replyText, now, targetAlertId);

  const safeEcho = replyText
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;');
  await sendTelegramMessage(
    config,
    chatIdStr,
    `✅ <b>Reply sent to scanner!</b>\n"${safeEcho}"`
  );
  return true;
}

/**
 * Starts lightweight long-polling so 1-tap Telegram linking works even on
 * localhost (where Telegram cannot reach an HTTPS webhook).
 */
export function startTelegramPolling(
  db: DatabaseSync,
  config: AppConfig
): () => void {
  if (!config.telegramBotToken) return () => {};

  let stopped = false;
  let offset = 0;
  let timer: ReturnType<typeof setTimeout> | null = null;

  const schedule = (delayMs: number) => {
    if (stopped) return;
    timer = setTimeout(() => {
      void poll();
    }, delayMs);
    timer.unref?.();
  };

  const poll = async () => {
    if (stopped) return;
    try {
      const resp = await fetch(
        `https://api.telegram.org/bot${config.telegramBotToken}/getUpdates?timeout=15&offset=${offset}`,
        { signal: AbortSignal.timeout(22_000) }
      );
      if (!resp.ok) {
        if (resp.status === 409) {
          console.warn(
            '[ParkPing] Telegram polling paused (webhook or another poller is active).'
          );
          return;
        }
        schedule(5000);
        return;
      }

      const data = (await resp.json()) as {
        ok?: boolean;
        result?: TelegramUpdatePayload[];
      };
      if (data.ok && Array.isArray(data.result)) {
        for (const update of data.result) {
          if (typeof update.update_id === 'number') {
            offset = Math.max(offset, update.update_id + 1);
          }
          try {
            await processTelegramUpdate(db, config, update);
          } catch (err) {
            console.error('[ParkPing] Failed to process Telegram update:', err);
          }
        }
      }
      schedule(1000);
    } catch {
      schedule(5000);
    }
  };

  console.log(
    `[ParkPing] Telegram polling active for @${config.telegramBotUsername ?? 'bot'}`
  );
  schedule(1200);

  return () => {
    stopped = true;
    if (timer) clearTimeout(timer);
  };
}
