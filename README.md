# TaskMaster

A full-stack task tracking and team collaboration application built with **Node.js**, **Express.js**, **SQLite**, and **WebSockets (`ws`)**, with a glassmorphic web UI.

## Features

- **Authentication & Profiles**: Register, log in (`bcryptjs` + JWT), update profile (`name`, `bio`), and log out with token blacklisting.
- **Task Management**: Create, update, complete, and delete tasks with priority (`low`, `medium`, `high`), status (`open`, `in_progress`, `completed`), due dates, search, and filtering.
- **Teams & Collaboration**: Create teams, invite members by email or join via invite code, share tasks, post comments, and upload attachments (`txt`, `pdf`, `png`, `jpg`, `webp`).
- **Real-Time Notifications**: WebSocket server (`/ws?token=<JWT>`) pushes live notifications for task assignments, updates, and comments.
- **AI Task Description**: `POST /api/tasks/generate-description` generates descriptions using Gemini API (when `GEMINI_API_KEY` is set) or a structured template fallback.
- **Production Hardening**: `helmet` security headers, `express-rate-limit` on auth routes, `SIGTERM`/`SIGINT` graceful shutdown, and strict `JWT_SECRET` check in production.

## Quick Start

```bash
npm install
npm start
```

Open **http://localhost:3000** in your browser.

### Environment Variables (optional)
Copy `.env.example` to `.env` to customize:
- `PORT` (default `3000`)
- `JWT_SECRET` (required when `NODE_ENV=production`)
- `DB_PATH` (default `./taskmaster.db`)
- `UPLOAD_DIR` (default `./uploads`)
- `GEMINI_API_KEY` (optional, for AI descriptions)

## Running Tests

```bash
npm test
```

## Project Structure

```text
├── public/               # Glassmorphic Web UI (HTML, CSS, JS)
├── src/
│   ├── app.js            # Express app, middleware & static UI
│   ├── server.js         # HTTP + WebSocket server & graceful shutdown
│   ├── db.js             # SQLite connection & schema
│   ├── middleware.js     # JWT auth, Zod validation & error handler
│   ├── notifications.js  # WebSocket server & notification helper
│   └── routes/
│       ├── auth.js       # Register, login, logout, profile
│       ├── teams.js      # Team creation, invites, membership
│       ├── tasks.js      # Task CRUD, filtering, search, AI helper
│       └── collaboration.js # Comments, attachments, notifications
└── tests/
    └── api.test.js       # Integration tests (node --test)
```

## API Reference

- **Auth**: `POST /api/auth/register`, `POST /api/auth/login`, `POST /api/auth/logout`, `GET /api/auth/profile`, `PUT /api/auth/profile`
- **Teams**: `POST /api/teams`, `GET /api/teams`, `POST /api/teams/join`, `GET /api/teams/:teamId`, `POST /api/teams/:teamId/members`
- **Tasks**: `POST /api/tasks`, `GET /api/tasks`, `GET /api/tasks/:taskId`, `PUT /api/tasks/:taskId`, `DELETE /api/tasks/:taskId`, `POST /api/tasks/generate-description`
- **Collaboration**: `POST /api/tasks/:taskId/comments`, `GET /api/tasks/:taskId/comments`, `POST /api/tasks/:taskId/attachments`, `GET /api/tasks/:taskId/attachments`, `GET /api/notifications`, `PUT /api/notifications/:id/read`
