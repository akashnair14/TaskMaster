require('dotenv').config();
const http = require('http');
const { getDb, closeDb } = require('./db');
const app = require('./app');
const { initWebSocketServer } = require('./notifications');

const PORT = parseInt(process.env.PORT || '3000', 10);

async function start() {
  if (process.env.NODE_ENV === 'production' && !process.env.JWT_SECRET) {
    throw new Error('JWT_SECRET must be set in production');
  }

  await getDb();
  const server = http.createServer(app);
  initWebSocketServer(server);

  server.listen(PORT, () => {
    console.log(`TaskMaster API listening on http://localhost:${PORT}`);
    console.log(`WebSocket notifications available at ws://localhost:${PORT}/ws`);
  });

  const shutdown = async () => {
    server.close(async () => {
      await closeDb();
      process.exit(0);
    });
  };

  process.on('SIGTERM', shutdown);
  process.on('SIGINT', shutdown);
}

start().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
