let token = localStorage.getItem('tm_token') || '';
let currentUser = null;
let authMode = 'login';
let activeFilter = 'all';
let activeTeamId = null;
let activeTaskId = null;
let ws = null;

const $ = (id) => document.getElementById(id);

function applyTheme(theme) {
  document.documentElement.setAttribute('data-theme', theme);
  localStorage.setItem('tm_theme', theme);
  $('theme-toggle').checked = theme === 'dark';
}

applyTheme(localStorage.getItem('tm_theme') || 'light');
$('theme-toggle').onchange = () => {
  applyTheme($('theme-toggle').checked ? 'dark' : 'light');
};

function showToast(message, type = 'success') {
  const container = $('toast-container');
  const el = document.createElement('div');
  el.className = `toast ${type === true ? 'error' : type}`;
  el.textContent = message;
  container.appendChild(el);
  setTimeout(() => el.remove(), 3500);
}

// Close modals on Escape or backdrop click
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') {
    document.querySelectorAll('.modal').forEach((m) => m.classList.add('hidden'));
  }
});
document.querySelectorAll('.modal').forEach((modal) => {
  modal.addEventListener('click', (e) => {
    if (e.target === modal) modal.classList.add('hidden');
  });
});

async function api(path, { method = 'GET', body } = {}) {
  const headers = {};
  if (token) headers.Authorization = `Bearer ${token}`;
  if (body && !(body instanceof FormData)) {
    headers['Content-Type'] = 'application/json';
  }
  const res = await fetch(path, {
    method,
    headers,
    body: body instanceof FormData ? body : body ? JSON.stringify(body) : undefined,
  });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error || 'Request failed');
  return data;
}

function showAuth() {
  $('auth-view').classList.remove('hidden');
  $('app-view').classList.add('hidden');
  if (ws) { ws.close(); ws = null; }
}

function showApp() {
  $('auth-view').classList.add('hidden');
  $('app-view').classList.remove('hidden');
  $('user-name').textContent = currentUser.name;
  connectWebSocket();
  loadTeams();
  loadTasks();
  loadNotifications();
}

function connectWebSocket() {
  if (!token || ws) return;
  const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
  ws = new WebSocket(`${proto}//${location.host}/ws?token=${encodeURIComponent(token)}`);
  ws.onmessage = (e) => {
    const msg = JSON.parse(e.data);
    if (msg.type === 'notification') {
      showToast(msg.data.message, 'info');
      loadNotifications();
      loadTasks();
    }
  };
}

// Auth tabs & submit
$('tab-login').onclick = () => {
  authMode = 'login';
  $('tab-login').classList.add('active');
  $('tab-register').classList.remove('active');
  $('name-field').classList.add('hidden');
  $('auth-submit').textContent = 'Log in';
};

$('tab-register').onclick = () => {
  authMode = 'register';
  $('tab-register').classList.add('active');
  $('tab-login').classList.remove('active');
  $('name-field').classList.remove('hidden');
  $('auth-submit').textContent = 'Create account';
};

$('auth-form').onsubmit = async (e) => {
  e.preventDefault();
  $('auth-error').classList.add('hidden');
  try {
    const email = $('auth-email').value;
    const password = $('auth-password').value;
    const body = authMode === 'register'
      ? { name: $('auth-name').value, email, password }
      : { email, password };

    const data = await api(`/api/auth/${authMode}`, { method: 'POST', body });
    token = data.token;
    currentUser = data.user;
    localStorage.setItem('tm_token', token);
    showApp();
  } catch (err) {
    $('auth-error').textContent = err.message;
    $('auth-error').classList.remove('hidden');
  }
};

$('logout-btn').onclick = async () => {
  try { await api('/api/auth/logout', { method: 'POST' }); } catch {}
  token = '';
  currentUser = null;
  localStorage.removeItem('tm_token');
  showAuth();
};

// Teams
async function loadTeams() {
  const { teams } = await api('/api/teams');
  const list = $('teams-list');
  list.innerHTML = '';
  teams.forEach((team) => {
    const btn = document.createElement('button');
    btn.className = `nav-item ${activeTeamId === team.id ? 'active' : ''}`;
    btn.textContent = `${team.name} (${team.invite_code})`;
    btn.onclick = () => {
      activeFilter = 'team';
      activeTeamId = team.id;
      document.querySelectorAll('.nav-item').forEach((el) => el.classList.remove('active'));
      btn.classList.add('active');
      loadTasks();
    };
    list.appendChild(btn);
  });
}

$('create-team-form').onsubmit = async (e) => {
  e.preventDefault();
  await api('/api/teams', { method: 'POST', body: { name: $('team-name-input').value } });
  $('team-name-input').value = '';
  loadTeams();
};

$('join-team-form').onsubmit = async (e) => {
  e.preventDefault();
  await api('/api/teams/join', { method: 'POST', body: { inviteCode: $('invite-code-input').value } });
  $('invite-code-input').value = '';
  loadTeams();
};

// Sidebar filters
document.querySelectorAll('.nav-item[data-filter]').forEach((btn) => {
  btn.onclick = () => {
    activeFilter = btn.dataset.filter;
    activeTeamId = null;
    document.querySelectorAll('.nav-item').forEach((el) => el.classList.remove('active'));
    btn.classList.add('active');
    loadTasks();
  };
});

$('search-input').oninput = () => loadTasks();
$('status-filter').onchange = () => loadTasks();

// Tasks
async function loadTasks() {
  const params = new URLSearchParams();
  if (activeFilter === 'mine') params.set('assignedTo', 'me');
  if (activeFilter === 'team' && activeTeamId) params.set('teamId', activeTeamId);
  if ($('status-filter').value) params.set('status', $('status-filter').value);
  if ($('search-input').value.trim()) params.set('search', $('search-input').value.trim());

  const { tasks } = await api(`/api/tasks?${params.toString()}`);
  $('stat-total').textContent = tasks.length;
  $('stat-progress').textContent = tasks.filter((t) => t.status === 'in_progress').length;
  $('stat-done').textContent = tasks.filter((t) => t.status === 'completed').length;

  const list = $('tasks-list');
  list.innerHTML = '';

  if (tasks.length === 0) {
    list.innerHTML = `
      <div class="empty-state">
        <h3>No tasks yet</h3>
        <p>Create a task to get started or adjust your filters.</p>
        <button class="btn btn-primary btn-sm" id="empty-new-task" type="button">+ Create Task</button>
      </div>
    `;
    $('empty-new-task').onclick = () => $('task-modal').classList.remove('hidden');
    return;
  }

  tasks.forEach((task) => {
    const card = document.createElement('div');
    card.className = 'task-card';
    card.innerHTML = `
      <div>
        <div class="task-title">${escapeHtml(task.title)}</div>
        <div class="task-meta">
          <span class="pill status-${task.status}">${task.status.replace('_', ' ')}</span>
          <span class="pill priority-${task.priority}">${task.priority}</span>
          ${task.due_date ? `<span>Due ${task.due_date}</span>` : ''}
        </div>
      </div>
      <div class="task-actions">
        ${task.status !== 'completed' ? '<button class="btn btn-secondary btn-sm complete-btn" type="button">Complete</button>' : ''}
        <button class="btn btn-ghost btn-sm btn-danger delete-btn" type="button">Delete</button>
      </div>
    `;

    card.querySelector('.task-title').onclick = () => openTaskDetail(task);
    const completeBtn = card.querySelector('.complete-btn');
    if (completeBtn) {
      completeBtn.onclick = async () => {
        await api(`/api/tasks/${task.id}`, { method: 'PUT', body: { status: 'completed' } });
        loadTasks();
      };
    }
    card.querySelector('.delete-btn').onclick = async () => {
      await api(`/api/tasks/${task.id}`, { method: 'DELETE' });
      loadTasks();
    };

    list.appendChild(card);
  });
}

// New Task Modal
$('new-task-btn').onclick = () => $('task-modal').classList.remove('hidden');
$('close-task-modal').onclick = () => $('task-modal').classList.add('hidden');

$('ai-desc-btn').onclick = async () => {
  const title = $('task-title').value.trim();
  if (!title) return showToast('Enter a task title first.', true);
  try {
    const { description } = await api('/api/tasks/generate-description', {
      method: 'POST',
      body: { title },
    });
    $('task-desc').value = description;
    showToast('Description generated');
  } catch (err) {
    showToast(err.message, true);
  }
};

$('new-task-form').onsubmit = async (e) => {
  e.preventDefault();
  await api('/api/tasks', {
    method: 'POST',
    body: {
      title: $('task-title').value,
      description: $('task-desc').value,
      priority: $('task-priority').value,
      dueDate: $('task-due').value || null,
      teamId: activeTeamId || null,
    },
  });
  $('new-task-form').reset();
  $('task-modal').classList.add('hidden');
  loadTasks();
};

// Task Detail Modal
async function openTaskDetail(task) {
  activeTaskId = task.id;
  $('detail-title').textContent = task.title;
  $('detail-desc').textContent = task.description || 'No description.';
  $('detail-meta').textContent = `Priority: ${task.priority}${task.due_date ? ` · Due: ${task.due_date}` : ''}`;
  $('detail-status').value = task.status;
  $('detail-modal').classList.remove('hidden');
  await Promise.all([loadComments(task.id), loadAttachments(task.id)]);
}

$('detail-status').onchange = async () => {
  try {
    await api(`/api/tasks/${activeTaskId}`, {
      method: 'PUT',
      body: { status: $('detail-status').value },
    });
    showToast('Status updated');
    loadTasks();
  } catch (err) {
    showToast(err.message, true);
  }
};

$('close-detail-modal').onclick = () => $('detail-modal').classList.add('hidden');

async function loadComments(taskId) {
  const { comments } = await api(`/api/tasks/${taskId}/comments`);
  $('comments-list').innerHTML = comments.length
    ? comments.map((c) => `<div class="comment-item"><strong>${escapeHtml(c.author_name)}:</strong> ${escapeHtml(c.content)}</div>`).join('')
    : '<p class="subtitle">No comments yet.</p>';
}

$('comment-form').onsubmit = async (e) => {
  e.preventDefault();
  await api(`/api/tasks/${activeTaskId}/comments`, {
    method: 'POST',
    body: { content: $('comment-input').value },
  });
  $('comment-input').value = '';
  loadComments(activeTaskId);
};

async function loadAttachments(taskId) {
  const { attachments } = await api(`/api/tasks/${taskId}/attachments`);
  $('attachments-list').innerHTML = attachments.length
    ? attachments.map((a) => `<div class="comment-item">${escapeHtml(a.original_name)} (${Math.round(a.size / 1024)} KB)</div>`).join('')
    : '<p class="subtitle">No attachments.</p>';
}

$('attachment-form').onsubmit = async (e) => {
  e.preventDefault();
  const file = $('attachment-input').files[0];
  if (!file) return;
  const form = new FormData();
  form.append('file', file);
  await api(`/api/tasks/${activeTaskId}/attachments`, { method: 'POST', body: form });
  $('attachment-form').reset();
  loadAttachments(activeTaskId);
};

// Notifications
async function loadNotifications() {
  const { notifications } = await api('/api/notifications');
  const unread = notifications.filter((n) => !n.is_read).length;
  $('notif-count').textContent = unread;
  $('notif-count').classList.toggle('hidden', unread === 0);
  const list = $('notif-list');
  list.innerHTML = '';
  if (!notifications.length) {
    list.innerHTML = '<p class="subtitle">No notifications.</p>';
    return;
  }
  notifications.forEach((n) => {
    const item = document.createElement('div');
    item.className = 'comment-item';
    item.style.cursor = n.is_read ? 'default' : 'pointer';
    item.style.opacity = n.is_read ? '0.65' : '1';
    item.textContent = n.message;
    if (!n.is_read) {
      item.onclick = async () => {
        await api(`/api/notifications/${n.id}/read`, { method: 'PUT' });
        loadNotifications();
      };
    }
    list.appendChild(item);
  });
}

// Profile Modal
$('user-name').onclick = () => {
  $('profile-name').value = currentUser.name;
  $('profile-bio').value = currentUser.bio || '';
  $('profile-modal').classList.remove('hidden');
};
$('close-profile-modal').onclick = () => $('profile-modal').classList.add('hidden');
$('profile-form').onsubmit = async (e) => {
  e.preventDefault();
  try {
    const { user } = await api('/api/auth/profile', {
      method: 'PUT',
      body: { name: $('profile-name').value, bio: $('profile-bio').value },
    });
    currentUser = user;
    $('user-name').textContent = user.name;
    $('profile-modal').classList.add('hidden');
    showToast('Profile updated');
  } catch (err) {
    showToast(err.message, true);
  }
};

$('notif-btn').onclick = () => $('notif-modal').classList.remove('hidden');
$('close-notif-modal').onclick = () => $('notif-modal').classList.add('hidden');

function escapeHtml(str) {
  return String(str).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

// Init
(async function init() {
  if (!token) return showAuth();
  try {
    const { user } = await api('/api/auth/profile');
    currentUser = user;
    showApp();
  } catch {
    localStorage.removeItem('tm_token');
    token = '';
    showAuth();
  }
})();
