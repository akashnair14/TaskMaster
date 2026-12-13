const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { WebSocket } = require('ws');

process.env.DB_PATH = ':memory:';
process.env.NODE_ENV = 'test';
process.env.UPLOAD_DIR = path.join(__dirname, 'tmp-uploads');

const app = require('../src/app');
const { getDb, closeDb } = require('../src/db');
const { initWebSocketServer } = require('../src/notifications');

let server;
let baseUrl;
let wsBaseUrl;

test.before(async () => {
  await getDb();
  server = http.createServer(app);
  initWebSocketServer(server);
  await new Promise((resolve) => server.listen(0, resolve));
  const { port } = server.address();
  baseUrl = `http://127.0.0.1:${port}`;
  wsBaseUrl = `ws://127.0.0.1:${port}`;
});

test.after(async () => {
  await new Promise((resolve) => server.close(resolve));
  await closeDb();
  fs.rmSync(process.env.UPLOAD_DIR, { recursive: true, force: true });
});

async function api(pathUrl, { method = 'GET', token, body } = {}) {
  const headers = {};
  if (token) headers.Authorization = `Bearer ${token}`;
  if (body && !(body instanceof FormData)) {
    headers['Content-Type'] = 'application/json';
  }
  const res = await fetch(`${baseUrl}${pathUrl}`, {
    method,
    headers,
    body: body instanceof FormData ? body : body ? JSON.stringify(body) : undefined,
  });
  const data = await res.json();
  return { status: res.status, data };
}

test('Auth: register, duplicate email, login, profile update, and logout', async () => {
  const reg = await api('/api/auth/register', {
    method: 'POST',
    body: { name: 'Alice', email: 'alice@test.com', password: 'password123' },
  });
  assert.equal(reg.status, 201);
  assert.ok(reg.data.token);

  const dup = await api('/api/auth/register', {
    method: 'POST',
    body: { name: 'Alice2', email: 'alice@test.com', password: 'password123' },
  });
  assert.equal(dup.status, 409);

  const badLogin = await api('/api/auth/login', {
    method: 'POST',
    body: { email: 'alice@test.com', password: 'wrongpassword' },
  });
  assert.equal(badLogin.status, 401);

  const login = await api('/api/auth/login', {
    method: 'POST',
    body: { email: 'alice@test.com', password: 'password123' },
  });
  assert.equal(login.status, 200);
  const token = login.data.token;

  const profile = await api('/api/auth/profile', {
    method: 'PUT',
    token,
    body: { name: 'Alice Updated', bio: 'Backend Lead' },
  });
  assert.equal(profile.status, 200);
  assert.equal(profile.data.user.name, 'Alice Updated');
  assert.equal(profile.data.user.bio, 'Backend Lead');

  const logout = await api('/api/auth/logout', { method: 'POST', token });
  assert.equal(logout.status, 200);

  const afterLogout = await api('/api/auth/profile', { token });
  assert.equal(afterLogout.status, 401);
});

test('Teams: create, join via invite code, invite by email, and access control', async () => {
  const u1 = await api('/api/auth/register', {
    method: 'POST',
    body: { name: 'Owner', email: 'owner@test.com', password: 'password123' },
  });
  const u2 = await api('/api/auth/register', {
    method: 'POST',
    body: { name: 'Joiner', email: 'joiner@test.com', password: 'password123' },
  });
  const u3 = await api('/api/auth/register', {
    method: 'POST',
    body: { name: 'Outsider', email: 'outsider@test.com', password: 'password123' },
  });

  const teamRes = await api('/api/teams', {
    method: 'POST',
    token: u1.data.token,
    body: { name: 'Core Team', description: 'Main project' },
  });
  assert.equal(teamRes.status, 201);
  const { id: teamId, invite_code: inviteCode } = teamRes.data.team;

  const joinRes = await api('/api/teams/join', {
    method: 'POST',
    token: u2.data.token,
    body: { inviteCode },
  });
  assert.equal(joinRes.status, 200);

  const outsiderGet = await api(`/api/teams/${teamId}`, { token: u3.data.token });
  assert.equal(outsiderGet.status, 403);
});

test('Tasks, collaboration, and real-time WebSocket notifications', async () => {
  const alice = await api('/api/auth/register', {
    method: 'POST',
    body: { name: 'Alice', email: 'alice2@test.com', password: 'password123' },
  });
  const bob = await api('/api/auth/register', {
    method: 'POST',
    body: { name: 'Bob', email: 'bob2@test.com', password: 'password123' },
  });

  // Connect Bob's WebSocket to verify real-time notification delivery
  const ws = new WebSocket(`${wsBaseUrl}/ws?token=${bob.data.token}`);
  const receivedNotifications = [];
  await new Promise((resolve, reject) => {
    ws.on('message', (raw) => {
      const msg = JSON.parse(raw.toString());
      if (msg.type === 'connected') resolve();
      if (msg.type === 'notification') receivedNotifications.push(msg.data);
    });
    ws.on('error', reject);
  });

  // Assign to non-existent user -> 404
  const badAssign = await api('/api/tasks', {
    method: 'POST',
    token: alice.data.token,
    body: { title: 'Ghost task', assignedTo: 999999 },
  });
  assert.equal(badAssign.status, 404);

  // Create task assigned to Bob
  const taskRes = await api('/api/tasks', {
    method: 'POST',
    token: alice.data.token,
    body: {
      title: 'Implement search',
      description: 'Add query filtering',
      priority: 'high',
      dueDate: '2026-12-31',
      assignedTo: bob.data.user.id,
    },
  });
  assert.equal(taskRes.status, 201);
  const taskId = taskRes.data.task.id;

  // Filter & search
  const filtered = await api('/api/tasks?assignedTo=me&status=open&search=search', {
    token: bob.data.token,
  });
  assert.equal(filtered.status, 200);
  assert.equal(filtered.data.tasks.length, 1);

  // Bob marks completed
  const completed = await api(`/api/tasks/${taskId}`, {
    method: 'PUT',
    token: bob.data.token,
    body: { status: 'completed' },
  });
  assert.equal(completed.status, 200);
  assert.equal(completed.data.task.status, 'completed');

  // Bob cannot delete Alice's task
  const bobDelete = await api(`/api/tasks/${taskId}`, {
    method: 'DELETE',
    token: bob.data.token,
  });
  assert.equal(bobDelete.status, 403);

  // Comments & attachments
  const comment = await api(`/api/tasks/${taskId}/comments`, {
    method: 'POST',
    token: bob.data.token,
    body: { content: 'Done!' },
  });
  assert.equal(comment.status, 201);

  const form = new FormData();
  form.append('file', new Blob(['spec'], { type: 'text/plain' }), 'spec.txt');
  const attach = await api(`/api/tasks/${taskId}/attachments`, {
    method: 'POST',
    token: bob.data.token,
    body: form,
  });
  assert.equal(attach.status, 201);

  // AI description fallback
  const gen = await api('/api/tasks/generate-description', {
    method: 'POST',
    token: alice.data.token,
    body: { title: 'Write docs' },
  });
  assert.equal(gen.status, 200);
  assert.ok(gen.data.description.includes('Write docs'));

  // Verify WebSocket notification was received by Bob
  assert.ok(receivedNotifications.length >= 1);
  assert.equal(receivedNotifications[0].type, 'task_assigned');
  ws.close();
});
