const express = require('express');
const crypto = require('crypto');
const { z } = require('zod');
const { getDb } = require('../db');
const { authenticate, validateBody } = require('../middleware');

const router = express.Router();

const createTeamSchema = z.object({
  name: z.string().trim().min(1, 'Team name is required').max(100),
  description: z.string().max(500).optional(),
});

const inviteMemberSchema = z.object({
  email: z.string().trim().email('Valid email is required').toLowerCase(),
  role: z.enum(['admin', 'member']).optional(),
});

const joinTeamSchema = z.object({
  inviteCode: z.string().trim().min(1, 'Invite code is required'),
});

router.use(authenticate);

router.post('/', validateBody(createTeamSchema), async (req, res, next) => {
  try {
    const { name, description = '' } = req.body;
    const db = await getDb();
    const inviteCode = crypto.randomBytes(6).toString('hex');

    const result = await db.run(
      'INSERT INTO teams (name, description, owner_id, invite_code) VALUES (?, ?, ?, ?)',
      [name, description, req.user.id, inviteCode]
    );

    await db.run(
      'INSERT INTO team_members (team_id, user_id, role) VALUES (?, ?, ?)',
      [result.lastID, req.user.id, 'owner']
    );

    const team = await db.get('SELECT * FROM teams WHERE id = ?', [result.lastID]);
    res.status(201).json({ team });
  } catch (err) {
    next(err);
  }
});

router.get('/', async (req, res, next) => {
  try {
    const db = await getDb();
    const teams = await db.all(
      `SELECT t.*, tm.role as my_role
       FROM teams t
       JOIN team_members tm ON t.id = tm.team_id
       WHERE tm.user_id = ?
       ORDER BY t.created_at DESC`,
      [req.user.id]
    );
    res.json({ teams });
  } catch (err) {
    next(err);
  }
});

router.post('/join', validateBody(joinTeamSchema), async (req, res, next) => {
  try {
    const { inviteCode } = req.body;
    const db = await getDb();

    const team = await db.get('SELECT * FROM teams WHERE invite_code = ?', [inviteCode]);
    if (!team) {
      return res.status(404).json({ error: 'Invalid invite code' });
    }

    const existing = await db.get(
      'SELECT * FROM team_members WHERE team_id = ? AND user_id = ?',
      [team.id, req.user.id]
    );
    if (existing) {
      return res.status(409).json({ error: 'Already a member of this team' });
    }

    await db.run(
      'INSERT INTO team_members (team_id, user_id, role) VALUES (?, ?, ?)',
      [team.id, req.user.id, 'member']
    );

    res.json({ message: 'Joined team successfully', team });
  } catch (err) {
    next(err);
  }
});

router.get('/:teamId', async (req, res, next) => {
  try {
    const db = await getDb();
    const membership = await db.get(
      'SELECT role FROM team_members WHERE team_id = ? AND user_id = ?',
      [req.params.teamId, req.user.id]
    );
    if (!membership) {
      return res.status(403).json({ error: 'Access denied' });
    }

    const team = await db.get('SELECT * FROM teams WHERE id = ?', [req.params.teamId]);
    const members = await db.all(
      `SELECT u.id, u.name, u.email, tm.role, tm.joined_at
       FROM team_members tm
       JOIN users u ON u.id = tm.user_id
       WHERE tm.team_id = ?`,
      [req.params.teamId]
    );

    res.json({ team, members });
  } catch (err) {
    next(err);
  }
});

router.post('/:teamId/members', validateBody(inviteMemberSchema), async (req, res, next) => {
  try {
    const { email, role = 'member' } = req.body;
    const db = await getDb();

    const membership = await db.get(
      'SELECT role FROM team_members WHERE team_id = ? AND user_id = ?',
      [req.params.teamId, req.user.id]
    );
    if (!membership || !['owner', 'admin'].includes(membership.role)) {
      return res.status(403).json({ error: 'Only team owners or admins can add members' });
    }

    const userToAdd = await db.get('SELECT id, name, email FROM users WHERE email = ?', [email]);
    if (!userToAdd) {
      return res.status(404).json({ error: 'User with that email not found' });
    }

    const existing = await db.get(
      'SELECT * FROM team_members WHERE team_id = ? AND user_id = ?',
      [req.params.teamId, userToAdd.id]
    );
    if (existing) {
      return res.status(409).json({ error: 'User is already a team member' });
    }

    await db.run(
      'INSERT INTO team_members (team_id, user_id, role) VALUES (?, ?, ?)',
      [req.params.teamId, userToAdd.id, role]
    );

    res.status(201).json({ member: { ...userToAdd, role } });
  } catch (err) {
    next(err);
  }
});

module.exports = router;
