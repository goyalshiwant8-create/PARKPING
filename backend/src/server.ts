import { createApp } from './app.js';

const { app, config, close } = createApp();

const server = app.listen(config.port, () => {
  console.log(`[ParkPing] Backend listening on http://localhost:${config.port}`);
});

function shutdown(): void {
  server.close(() => {
    close();
    process.exit(0);
  });
}

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
