import { createApp } from './app.js';
import { startTelegramPolling } from './services/telegram.js';

const { app, db, config, close } = createApp();

// Use long-polling automatically when TELEGRAM_BOT_TOKEN is set and no webhook secret is configured.
const stopTelegramPolling =
  config.telegramBotToken &&
  !config.telegramWebhookSecret &&
  process.env.TELEGRAM_POLLING !== 'false'
    ? startTelegramPolling(db, config)
    : () => {};

const server = app.listen(config.port, () => {
  console.log(`[ParkPing] Backend listening on http://localhost:${config.port}`);
});

function shutdown(): void {
  stopTelegramPolling();
  server.close(() => {
    close();
    process.exit(0);
  });
}

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
