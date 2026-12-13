const express = require('express');
const fs = require('fs');
const path = require('path');
const multer = require('multer');
const { z } = require('zod');
const uploadDir = process.env.UPLOAD_DIR || './uploads';
const { getDb } = require('../db');
const { authenticate, validateBody } = require('../middleware');
const { canAccessTask } = require('./tasks');
const { notifyUser } = require('../notifications');

const router = express.Router();

fs.mkdirSync(uploadDir, { recursive: true });

const storage = multer.diskStorage({
  destination: (req, file, cb) => cb(null, uploadDir),
  filename: (req, file, cb) => {
    const safeName = `${Date.now()}-${file.originalname.replace(/[^a-zA-Z0-9._-]/g, '_')}`;
    cb(null, safeName);
  },
});

const allowedMimeTypes = new Set([
  'text/plain',
  'application/pdf',
  'image/png',
  'image/jpeg',
  'image/webp',
]);

const upload = multer({
  storage,
  limits: { fileSize: 10 * 1024 * 1024 }, // 10 MB
  fileFilter: (req, file, cb) => {
    if (allowedMimeTypes.has(file.mimetype)) return cb(null, true);
    cb(new multer.MulterError('LIMIT_UNEXPECTED_FILE', 'Unsupported file type'));
  },
});

const commentSchema = z.object({
  content: z.string().trim().min(1, 'Comment content is required').max(2000),
});

router.use(authenticate);

async function requireTaskAccess(req, res, next) {
  try {
    const db = await getDb();
    const task = await db.get('SELECT * FROM tasks WHERE id = ?', [req.params.taskId]);
    if (!(await canAccessTask(db, task, req.user.id))) {
      return res.status(404).json({ error: 'Task not found' });
    }
    req.db = db;
    req.task = task;
    next();
  } catch (err) {
    next(err);
  }
}

router.post('/tasks/:taskId/comments', requireTaskAccess, validateBody(commentSchema), async (req, res, next) => {
  try {
    const { db, task } = req;

    const result = await db.run(
      'INSERT INTO comments (task_id, user_id, content) VALUES (?, ?, ?)',
      [task.id, req.user.id, req.body.content]
    );

    const comment = await db.get(
      `SELECT c.*, u.name as author_name
       FROM comments c
       JOIN users u ON u.id = c.user_id
       WHERE c.id = ?`,
      [result.lastID]
    );

    if (task.assigned_to && task.assigned_to !== req.user.id) {
      await notifyUser(task.assigned_to, {
        type: 'comment_added',
        message: `${req.user.name} commented on "${task.title}"`,
        taskId: task.id,
      });
    }

    res.status(201).json({ comment });
  } catch (err) {
    next(err);
  }
});

router.get('/tasks/:taskId/comments', requireTaskAccess, async (req, res, next) => {
  try {
    const { db, task } = req;

    const comments = await db.all(
      `SELECT c.*, u.name as author_name
       FROM comments c
       JOIN users u ON u.id = c.user_id
       WHERE c.task_id = ?
       ORDER BY c.created_at ASC`,
      [task.id]
    );

    res.json({ comments });
  } catch (err) {
    next(err);
  }
});

router.post('/tasks/:taskId/attachments', upload.single('file'), async (req, res, next) => {
  try {
    if (!req.file) {
      return res.status(400).json({ error: 'File is required' });
    }

    const db = await getDb();
    const task = await db.get('SELECT * FROM tasks WHERE id = ?', [req.params.taskId]);
    if (!(await canAccessTask(db, task, req.user.id))) {
      fs.unlink(req.file.path, () => {});
      return res.status(404).json({ error: 'Task not found' });
    }

    const result = await db.run(
      `INSERT INTO attachments (task_id, user_id, filename, original_name, mime_type, size, path)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
      [
        task.id,
        req.user.id,
        req.file.filename,
        req.file.originalname,
        req.file.mimetype,
        req.file.size,
        path.resolve(req.file.path),
      ]
    );

    const attachment = await db.get('SELECT * FROM attachments WHERE id = ?', [result.lastID]);
    res.status(201).json({ attachment });
  } catch (err) {
    next(err);
  }
});

router.get('/tasks/:taskId/attachments', requireTaskAccess, async (req, res, next) => {
  try {
    const { db, task } = req;

    const attachments = await db.all(
      'SELECT * FROM attachments WHERE task_id = ? ORDER BY created_at DESC',
      [task.id]
    );
    res.json({ attachments });
  } catch (err) {
    next(err);
  }
});

router.get('/notifications', async (req, res, next) => {
  try {
    const db = await getDb();
    const notifications = await db.all(
      'SELECT * FROM notifications WHERE user_id = ? ORDER BY created_at DESC LIMIT 50',
      [req.user.id]
    );
    res.json({ notifications });
  } catch (err) {
    next(err);
  }
});

router.put('/notifications/:id/read', async (req, res, next) => {
  try {
    const db = await getDb();
    await db.run(
      'UPDATE notifications SET is_read = 1 WHERE id = ? AND user_id = ?',
      [req.params.id, req.user.id]
    );
    res.json({ message: 'Notification marked as read' });
  } catch (err) {
    next(err);
  }
});

module.exports = router;
