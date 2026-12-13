const express = require('express');
const { z } = require('zod');
const { getDb } = require('../db');
const { authenticate, validateBody } = require('../middleware');
const { notifyUser } = require('../notifications');

const router = express.Router();

const createTaskSchema = z.object({
  title: z.string().trim().min(1, 'Title is required').max(200),
  description: z.string().max(2000).optional(),
  status: z.enum(['open', 'in_progress', 'completed']).optional(),
  priority: z.enum(['low', 'medium', 'high']).optional(),
  dueDate: z.string().optional().nullable(),
  teamId: z.number().int().positive().optional().nullable(),
  assignedTo: z.number().int().positive().optional().nullable(),
});

const updateTaskSchema = z.object({
  title: z.string().trim().min(1).max(200).optional(),
  description: z.string().max(2000).optional(),
  status: z.enum(['open', 'in_progress', 'completed']).optional(),
  priority: z.enum(['low', 'medium', 'high']).optional(),
  dueDate: z.string().optional().nullable(),
  assignedTo: z.number().int().positive().optional().nullable(),
});

const generateDescriptionSchema = z.object({
  title: z.string().trim().min(1, 'Title is required').max(200),
  context: z.string().max(500).optional(),
});

router.use(authenticate);

/**
 * Checks whether the current user can access a task (creator, assignee, or member of task's team).
 */
async function canAccessTask(db, task, userId) {
  if (!task) return false;
  if (task.created_by === userId || task.assigned_to === userId) return true;
  if (task.team_id) {
    const member = await db.get(
      'SELECT 1 FROM team_members WHERE team_id = ? AND user_id = ?',
      [task.team_id, userId]
    );
    return Boolean(member);
  }
  return false;
}

router.post('/generate-description', validateBody(generateDescriptionSchema), async (req, res, next) => {
  try {
    const { title, context = '' } = req.body;

    if (process.env.GEMINI_API_KEY) {
      const response = await fetch(
        `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.0-flash:generateContent?key=${encodeURIComponent(process.env.GEMINI_API_KEY)}`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            contents: [
              {
                parts: [
                  {
                    text: `Write a concise, actionable task description (2-4 bullet points) for a task titled "${title}". ${context ? `Additional context: ${context}` : ''}`,
                  },
                ],
              },
            ],
          }),
        }
      );
      if (response.ok) {
        const data = await response.json();
        const generated = data?.candidates?.[0]?.content?.parts?.[0]?.text;
        if (generated) {
          return res.json({ description: generated.trim(), source: 'gemini' });
        }
      }
    }

    const fallback = [
      `Objective: Complete "${title}".`,
      context ? `Context: ${context}` : 'Context: Align with team priorities and acceptance criteria.',
      'Next steps: Break down subtasks, implement changes, and verify before marking completed.',
    ].join('\n');

    res.json({ description: fallback, source: 'template' });
  } catch (err) {
    next(err);
  }
});

router.post('/', validateBody(createTaskSchema), async (req, res, next) => {
  try {
    const {
      title,
      description = '',
      status = 'open',
      priority = 'medium',
      dueDate = null,
      teamId = null,
      assignedTo = null,
    } = req.body;
    const db = await getDb();

    if (assignedTo) {
      const assigneeUser = await db.get('SELECT id FROM users WHERE id = ?', [assignedTo]);
      if (!assigneeUser) {
        return res.status(404).json({ error: 'Assignee user not found' });
      }
    }

    if (teamId) {
      const membership = await db.get(
        'SELECT 1 FROM team_members WHERE team_id = ? AND user_id = ?',
        [teamId, req.user.id]
      );
      if (!membership) {
        return res.status(403).json({ error: 'You are not a member of this team' });
      }
      if (assignedTo) {
        const assigneeMember = await db.get(
          'SELECT 1 FROM team_members WHERE team_id = ? AND user_id = ?',
          [teamId, assignedTo]
        );
        if (!assigneeMember) {
          return res.status(400).json({ error: 'Assignee must be a member of the team' });
        }
      }
    }

    const result = await db.run(
      `INSERT INTO tasks (title, description, status, priority, due_date, team_id, created_by, assigned_to)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      [title, description, status, priority, dueDate, teamId, req.user.id, assignedTo]
    );

    const task = await db.get('SELECT * FROM tasks WHERE id = ?', [result.lastID]);

    if (assignedTo && assignedTo !== req.user.id) {
      await notifyUser(assignedTo, {
        type: 'task_assigned',
        message: `${req.user.name} assigned you to task "${task.title}"`,
        taskId: task.id,
      });
    }

    res.status(201).json({ task });
  } catch (err) {
    next(err);
  }
});

router.get('/', async (req, res, next) => {
  try {
    const { status, priority, teamId, assignedTo, search, sortBy = 'created_at', order = 'desc' } = req.query;
    const db = await getDb();

    const conditions = [
      `(t.created_by = ? OR t.assigned_to = ? OR t.team_id IN (SELECT team_id FROM team_members WHERE user_id = ?))`,
    ];
    const params = [req.user.id, req.user.id, req.user.id];

    if (status) {
      conditions.push('t.status = ?');
      params.push(status);
    }
    if (priority) {
      conditions.push('t.priority = ?');
      params.push(priority);
    }
    if (teamId) {
      conditions.push('t.team_id = ?');
      params.push(Number(teamId));
    }
    if (assignedTo === 'me') {
      conditions.push('t.assigned_to = ?');
      params.push(req.user.id);
    } else if (assignedTo) {
      conditions.push('t.assigned_to = ?');
      params.push(Number(assignedTo));
    }
    if (search) {
      conditions.push('(t.title LIKE ? OR t.description LIKE ?)');
      const term = `%${search}%`;
      params.push(term, term);
    }

    const allowedSort = new Set(['created_at', 'due_date', 'priority', 'status', 'title']);
    const sortColumn = allowedSort.has(sortBy) ? `t.${sortBy}` : 't.created_at';
    const sortOrder = String(order).toLowerCase() === 'asc' ? 'ASC' : 'DESC';

    const tasks = await db.all(
      `SELECT t.* FROM tasks t WHERE ${conditions.join(' AND ')} ORDER BY ${sortColumn} ${sortOrder}`,
      params
    );

    res.json({ tasks });
  } catch (err) {
    next(err);
  }
});

router.get('/:taskId', async (req, res, next) => {
  try {
    const db = await getDb();
    const task = await db.get('SELECT * FROM tasks WHERE id = ?', [req.params.taskId]);
    if (!(await canAccessTask(db, task, req.user.id))) {
      return res.status(404).json({ error: 'Task not found' });
    }
    res.json({ task });
  } catch (err) {
    next(err);
  }
});

router.put('/:taskId', validateBody(updateTaskSchema), async (req, res, next) => {
  try {
    const db = await getDb();
    const task = await db.get('SELECT * FROM tasks WHERE id = ?', [req.params.taskId]);
    if (!(await canAccessTask(db, task, req.user.id))) {
      return res.status(404).json({ error: 'Task not found' });
    }

    const { title, description, status, priority, dueDate, assignedTo } = req.body;

    if (assignedTo !== undefined && assignedTo !== null) {
      const assigneeUser = await db.get('SELECT id FROM users WHERE id = ?', [assignedTo]);
      if (!assigneeUser) {
        return res.status(404).json({ error: 'Assignee user not found' });
      }
    }

    if (assignedTo !== undefined && assignedTo !== null && task.team_id) {
      const assigneeMember = await db.get(
        'SELECT 1 FROM team_members WHERE team_id = ? AND user_id = ?',
        [task.team_id, assignedTo]
      );
      if (!assigneeMember) {
        return res.status(400).json({ error: 'Assignee must be a member of the team' });
      }
    }

    await db.run(
      `UPDATE tasks
       SET title = ?, description = ?, status = ?, priority = ?, due_date = ?, assigned_to = ?, updated_at = CURRENT_TIMESTAMP
       WHERE id = ?`,
      [
        title !== undefined ? title : task.title,
        description !== undefined ? description : task.description,
        status !== undefined ? status : task.status,
        priority !== undefined ? priority : task.priority,
        dueDate !== undefined ? dueDate : task.due_date,
        assignedTo !== undefined ? assignedTo : task.assigned_to,
        task.id,
      ]
    );

    const updated = await db.get('SELECT * FROM tasks WHERE id = ?', [task.id]);

    if (assignedTo && assignedTo !== task.assigned_to && assignedTo !== req.user.id) {
      await notifyUser(assignedTo, {
        type: 'task_assigned',
        message: `${req.user.name} assigned you to task "${updated.title}"`,
        taskId: updated.id,
      });
    } else if (updated.assigned_to && updated.assigned_to !== req.user.id) {
      await notifyUser(updated.assigned_to, {
        type: 'task_updated',
        message: `${req.user.name} updated task "${updated.title}"`,
        taskId: updated.id,
      });
    }

    res.json({ task: updated });
  } catch (err) {
    next(err);
  }
});

router.delete('/:taskId', async (req, res, next) => {
  try {
    const db = await getDb();
    const task = await db.get('SELECT * FROM tasks WHERE id = ?', [req.params.taskId]);
    if (!(await canAccessTask(db, task, req.user.id))) {
      return res.status(404).json({ error: 'Task not found' });
    }
    if (task.created_by !== req.user.id) {
      return res.status(403).json({ error: 'Only the task creator can delete this task' });
    }

    await db.run('DELETE FROM tasks WHERE id = ?', [task.id]);
    res.json({ message: 'Task deleted successfully' });
  } catch (err) {
    next(err);
  }
});

module.exports = router;
module.exports.canAccessTask = canAccessTask;
