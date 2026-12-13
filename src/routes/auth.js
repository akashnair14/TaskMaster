const express = require('express');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const { z } = require('zod');
const config = { jwtExpiresIn: process.env.JWT_EXPIRES_IN || '7d' };
const { getDb } = require('../db');
const { authenticate, validateBody, JWT_SECRET } = require('../middleware');

const router = express.Router();

const registerSchema = z.object({
  name: z.string().trim().min(1, 'Name is required').max(100),
  email: z.string().trim().email('Valid email is required').toLowerCase(),
  password: z.string().min(6, 'Password must be at least 6 characters').max(128),
  bio: z.string().max(500).optional(),
});

const loginSchema = z.object({
  email: z.string().trim().email('Valid email is required').toLowerCase(),
  password: z.string().min(1, 'Password is required'),
});

const updateProfileSchema = z.object({
  name: z.string().trim().min(1).max(100).optional(),
  bio: z.string().max(500).optional(),
});

router.post('/register', validateBody(registerSchema), async (req, res, next) => {
  try {
    const { name, email, password, bio = '' } = req.body;
    const db = await getDb();

    const existing = await db.get('SELECT id FROM users WHERE email = ?', [email]);
    if (existing) {
      return res.status(409).json({ error: 'Email already registered' });
    }

    const passwordHash = await bcrypt.hash(password, 10);
    const result = await db.run(
      'INSERT INTO users (name, email, password_hash, bio) VALUES (?, ?, ?, ?)',
      [name, email, passwordHash, bio]
    );

    const user = await db.get(
      'SELECT id, name, email, bio, created_at, updated_at FROM users WHERE id = ?',
      [result.lastID]
    );

    const token = jwt.sign({ userId: user.id }, JWT_SECRET, {
      expiresIn: config.jwtExpiresIn,
    });

    res.status(201).json({ user, token });
  } catch (err) {
    next(err);
  }
});

router.post('/login', validateBody(loginSchema), async (req, res, next) => {
  try {
    const { email, password } = req.body;
    const db = await getDb();

    const user = await db.get('SELECT * FROM users WHERE email = ?', [email]);
    if (!user) {
      return res.status(401).json({ error: 'Invalid email or password' });
    }

    const valid = await bcrypt.compare(password, user.password_hash);
    if (!valid) {
      return res.status(401).json({ error: 'Invalid email or password' });
    }

    const token = jwt.sign({ userId: user.id }, JWT_SECRET, {
      expiresIn: config.jwtExpiresIn,
    });

    const { password_hash, ...safeUser } = user;
    res.json({ user: safeUser, token });
  } catch (err) {
    next(err);
  }
});

router.post('/logout', authenticate, async (req, res, next) => {
  try {
    const db = await getDb();
    await db.run(
      'INSERT OR IGNORE INTO token_blacklist (token, expires_at) VALUES (?, ?)',
      [req.token, req.tokenExp || Math.floor(Date.now() / 1000) + 86400]
    );
    res.json({ message: 'Logged out successfully' });
  } catch (err) {
    next(err);
  }
});

router.get('/profile', authenticate, (req, res) => {
  res.json({ user: req.user });
});

router.put('/profile', authenticate, validateBody(updateProfileSchema), async (req, res, next) => {
  try {
    const { name, bio } = req.body;
    const db = await getDb();

    const nextName = name !== undefined ? name : req.user.name;
    const nextBio = bio !== undefined ? bio : req.user.bio;

    await db.run(
      'UPDATE users SET name = ?, bio = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?',
      [nextName, nextBio, req.user.id]
    );

    const updated = await db.get(
      'SELECT id, name, email, bio, created_at, updated_at FROM users WHERE id = ?',
      [req.user.id]
    );
    res.json({ user: updated });
  } catch (err) {
    next(err);
  }
});

module.exports = router;
