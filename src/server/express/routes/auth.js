const express = require('express');
const bcrypt = require('bcryptjs');
const { z } = require('zod');
const { ensureDatabase } = require('../../db');
const { initUserModel } = require('../../models/User');
const { signToken, setAuthCookie, clearAuthCookie } = require('../../auth/jwt');

const router = express.Router();

const loginSchema = z.object({
  email: z.string().email(),
  password: z.string().min(6),
});

const registerSchema = z.object({
  name: z.string().min(2),
  email: z.string().email(),
  password: z.string().min(6),
  telefone: z.string().optional(),
  cidade: z.string().optional(),
  estado: z.string().optional(),
  foto: z.string().optional(),
  cep: z.string().optional(),
});

router.post('/login', async (req, res) => {
  try {
    const data = loginSchema.parse(req.body);

    const sequelize = await ensureDatabase();
    const User = initUserModel(sequelize);

    const user = await User.findOne({ where: { email: data.email } });
    if (!user) {
      return res.status(401).json({ error: 'Invalid credentials' });
    }

    const isValid = await bcrypt.compare(data.password, user.passwordHash);
    if (!isValid) {
      return res.status(401).json({ error: 'Invalid credentials' });
    }

    const token = signToken({ id: user.id, email: user.email });
    setAuthCookie(res, token);

    return res.json({
      user: { id: user.id, name: user.name, email: user.email },
    });
  } catch (err) {
    if (err.name === 'ZodError') {
      return res.status(400).json({ error: 'Invalid input', details: err.errors });
    }
    console.error(err);
    return res.status(500).json({ error: 'Server error' });
  }
});

router.post('/register', async (req, res) => {
  try {
    const data = registerSchema.parse(req.body);

    // Try to lookup CEP and geocode
    const { lookupCep, geocodeAddress, geocodeByCep } = require('../../utils/geocode');
    let cepInfo = null;
    let coords = null;
    if (data.cep) {
      const result = await geocodeByCep(data.cep);
      if (result) {
        cepInfo = result.info;
        coords = result.coords;
      }
    }

    const sequelize = await ensureDatabase();
    const User = initUserModel(sequelize);

    const existing = await User.findOne({ where: { email: data.email } });
    if (existing) {
      return res.status(409).json({ error: 'Email already exists' });
    }

    const passwordHash = await bcrypt.hash(data.password, 10);
    const user = await User.create({
      name: data.name,
      email: data.email,
      passwordHash,
      telefone: data.telefone || null,
      cidade: cepInfo?.city || data.cidade || null,
      estado: cepInfo?.state || data.estado || null,
      foto: data.foto || null,
      cep: cepInfo?.cep || data.cep || null,
      latitude: coords?.latitude ?? null,
      longitude: coords?.longitude ?? null,
    });

    const token = signToken({ id: user.id, email: user.email });
    setAuthCookie(res, token);

    return res.status(201).json({
      user: { id: user.id, name: user.name, email: user.email },
    });
  } catch (err) {
    if (err.name === 'ZodError') {
      return res.status(400).json({ error: 'Invalid input', details: err.errors });
    }
    console.error(err);
    return res.status(500).json({ error: 'Server error' });
  }
});

router.post('/logout', (req, res) => {
  clearAuthCookie(res);
  return res.status(200).json({ message: 'Logged out' });
});

router.post('/google', async (req, res) => {
  try {
    const { idToken } = req.body || {};
    if (!idToken) return res.status(400).json({ error: 'Missing idToken' });

    const { OAuth2Client } = require('google-auth-library');
    const client = new OAuth2Client(process.env.GOOGLE_CLIENT_ID);
    const ticket = await client.verifyIdToken({ idToken, audience: process.env.GOOGLE_CLIENT_ID });
    const payload = ticket.getPayload();
    if (!payload || !payload.email) return res.status(400).json({ error: 'Invalid token payload' });

    const email = payload.email;
    const name = payload.name || email.split('@')[0];
    const picture = payload.picture || null;

    const sequelize = await ensureDatabase();
    const User = initUserModel(sequelize);

    let user = await User.findOne({ where: { email } });
    if (!user) {
      const crypto = require('crypto');
      const randomPass = crypto.randomBytes(16).toString('hex');
      const passwordHash = await bcrypt.hash(randomPass, 10);
      user = await User.create({
        name,
        email,
        passwordHash,
        foto: picture,
      });
    }

    const token = signToken({ id: user.id, email: user.email });
    setAuthCookie(res, token);

    return res.status(200).json({
      user: {
        id: user.id,
        name: user.name,
        email: user.email,
        foto: user.foto,
      },
    });
  } catch (err) {
    console.error(err);
    return res.status(500).json({ error: 'Server error' });
  }
});

module.exports = router;
