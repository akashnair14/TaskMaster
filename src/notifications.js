const { WebSocketServer } = require('ws');
const jwt = require('jsonwebtoken');
const { getDb } = require('./db');
const { JWT_SECRET } = require('./middleware');

const clients = new Map();

function initWebSocketServer(server) {
  const wss = new WebSocketServer({ server, path: '/ws' });

  wss.on('connection', (ws, req) => {
    try {
      const url = new URL(req.url, 'http://localhost');
      const token = url.searchParams.get('token');
      if (!token) {
        ws.close(4001, 'Authentication token required');
        return;
      }

      const { userId } = jwt.verify(token, JWT_SECRET);
      if (!clients.has(userId)) clients.set(userId, new Set());
      clients.get(userId).add(ws);

      ws.send(JSON.stringify({ type: 'connected', userId }));
      ws.on('close', () => {
        const sockets = clients.get(userId);
        if (sockets) {
          sockets.delete(ws);
          if (sockets.size === 0) clients.delete(userId);
        }
      });
    } catch {
      ws.close(4001, 'Invalid or expired token');
    }
  });

  return wss;
}

async function notifyUser(userId, { type, message, taskId = null }) {
  if (!userId) return;

  const db = await getDb();
  const result = await db.run(
    'INSERT INTO notifications (user_id, type, message, task_id) VALUES (?, ?, ?, ?)',
    [userId, type, message, taskId]
  );
  const notification = await db.get('SELECT * FROM notifications WHERE id = ?', [result.lastID]);

  const sockets = clients.get(userId);
  if (sockets) {
    const payload = JSON.stringify({ type: 'notification', data: notification });
    for (const ws of sockets) {
      if (ws.readyState === 1) ws.send(payload);
    }
  }

  return notification;
}

module.exports = { initWebSocketServer, notifyUser };
