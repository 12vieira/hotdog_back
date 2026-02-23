const express = require('express');
const { z } = require('zod');
const formidable = require('formidable');
const path = require('path');
const fs = require('fs');
const { ensureDatabase } = require('../../db');
const { initUserModel } = require('../../models/User');
const { initPetModel } = require('../../models/Pet');
const { getTokenFromRequest, verifyToken } = require('../../auth/jwt');
const { toPetDto, toPetDtoList } = require('../../dto/pet');

const router = express.Router();

const createSchema = z.object({
  name: z.string().min(1),
  species: z.string().min(1),
  breed: z.string().optional().nullable(),
  sex: z.string().optional().nullable(),
  latitude: z.coerce.number().optional().nullable(),
  longitude: z.coerce.number().optional().nullable(),
  ageMonths: z.coerce.number().int().nonnegative().optional().nullable(),
  age: z.coerce.number().int().nonnegative().optional().nullable(),
  description: z.string().optional().nullable(),
  bio: z.string().optional().nullable(),
  city: z.string().optional().nullable(),
  state: z.string().optional().nullable(),
  mainPhoto: z.string().optional().nullable(),
  additionalPhotos: z.array(z.string()).optional().nullable(),
});

const updateSchema = z.object({
  name: z.string().min(1).optional(),
  species: z.string().min(1).optional(),
  breed: z.string().optional().nullable(),
  sex: z.string().optional().nullable(),
  latitude: z.coerce.number().optional().nullable(),
  longitude: z.coerce.number().optional().nullable(),
  ageMonths: z.coerce.number().int().nonnegative().optional().nullable(),
  age: z.coerce.number().int().nonnegative().optional().nullable(),
  description: z.string().optional().nullable(),
  bio: z.string().optional().nullable(),
  city: z.string().optional().nullable(),
  state: z.string().optional().nullable(),
  mainPhoto: z.string().optional().nullable(),
  additionalPhotos: z.array(z.string()).optional().nullable(),
});

const uploadDir = path.join(process.cwd(), 'public', 'uploads');

async function ensureUploadDir() {
  await fs.promises.mkdir(uploadDir, { recursive: true });
}

function normalizeFiles(files, key) {
  if (!files || !files[key]) return [];
  const value = files[key];
  return Array.isArray(value) ? value : [value];
}

async function saveFile(file) {
  if (!file) return null;
  const ext = path.extname(file.originalFilename || '') || '';
  const filename = `${Date.now()}-${Math.round(Math.random() * 1e9)}${ext}`;
  const dest = path.join(uploadDir, filename);
  await fs.promises.rename(file.filepath, dest);
  return `/uploads/${filename}`;
}

async function parseMultipart(req) {
  await ensureUploadDir();
  const form = (typeof formidable === 'function' ? formidable : formidable.formidable)({
    multiples: true,
    keepExtensions: true,
    uploadDir,
  });

  return new Promise((resolve, reject) => {
    form.parse(req, async (err, fields, files) => {
      if (err) return reject(err);
      try {
        const mainPhotoFile = normalizeFiles(files, 'mainPhoto')[0];
        const additionalFiles = normalizeFiles(files, 'additionalPhotos');

        const mainPhotoUrl = await saveFile(mainPhotoFile);
        const additionalUrls = [];
        for (const f of additionalFiles) {
          const url = await saveFile(f);
          if (url) additionalUrls.push(url);
        }

        resolve({
          fields,
          uploaded: {
            mainPhoto: mainPhotoUrl || null,
            additionalPhotos: additionalUrls,
          },
        });
      } catch (fileErr) {
        reject(fileErr);
      }
    });
  });
}

function normalizeFields(fields) {
  const get = (key) => (Array.isArray(fields[key]) ? fields[key][0] : fields[key]);
  return {
    name: get('name'),
    species: get('species'),
    breed: get('breed'),
    sex: get('sex'),
    latitude: get('latitude'),
    longitude: get('longitude'),
    ageMonths: get('ageMonths'),
    age: get('age'),
    description: get('description'),
    bio: get('bio'),
    city: get('city'),
    state: get('state'),
  };
}

router.get('/', async (req, res) => {
  try {
    const qLat = typeof req.query.lat !== 'undefined' ? Number(req.query.lat) : null;
    const qLng = typeof req.query.lng !== 'undefined' ? Number(req.query.lng) : null;
    const radiusKm = typeof req.query.radiusKm !== 'undefined' ? Number(req.query.radiusKm) : null;
    // pagination
    const rawLimit = typeof req.query.limit !== 'undefined' ? Number(req.query.limit) : null;
    const rawPage = typeof req.query.page !== 'undefined' ? Number(req.query.page) : null;
    const DEFAULT_LIMIT = 20;
    const MAX_LIMIT = 100;
    const limit = Number.isInteger(rawLimit) && rawLimit > 0 ? Math.min(rawLimit, MAX_LIMIT) : DEFAULT_LIMIT;
    const page = Number.isInteger(rawPage) && rawPage > 0 ? rawPage : 1;
    const offset = (page - 1) * limit;

    const sequelize = await ensureDatabase();
    const Pet = initPetModel(sequelize);
    const pets = await Pet.findAll({ order: [['createdAt', 'DESC']] });

    const toRad = (v) => (v * Math.PI) / 180;
    const R = 6371; // km
    const haversine = (lat1, lon1, lat2, lon2) => {
      if (lat1 == null || lon1 == null || lat2 == null || lon2 == null) return null;
      const dLat = toRad(lat2 - lat1);
      const dLon = toRad(lon2 - lon1);
      const a = Math.sin(dLat / 2) * Math.sin(dLat / 2) + Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) * Math.sin(dLon / 2);
      const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
      return R * c;
    };

    let centerLat = null;
    let centerLng = null;
    const hasQueryCoords = !Number.isNaN(qLat) && !Number.isNaN(qLng) && qLat !== null && qLng !== null;
    const hasRadius = radiusKm !== null && !Number.isNaN(radiusKm) && radiusKm > 0;

    if (hasQueryCoords) {
      centerLat = qLat;
      centerLng = qLng;
    } else if (hasRadius) {
      // Use authenticated user's saved location as center
      const token = getTokenFromRequest(req);
      if (!token) return res.status(401).json({ error: 'Unauthorized' });
      let payload;
      try {
        payload = verifyToken(token);
      } catch (err) {
        return res.status(401).json({ error: 'Invalid or expired token' });
      }

      const User = initUserModel(sequelize);
      const user = await User.findByPk(payload.id);
      if (!user || user.latitude == null || user.longitude == null) {
        return res.status(400).json({ error: 'User location not available' });
      }

      centerLat = user.latitude;
      centerLng = user.longitude;
    }

    if (centerLat !== null && centerLng !== null) {
      const petsWithDistance = pets
        .map((p) => {
          const plain = typeof p.toJSON === 'function' ? p.toJSON() : p;
          const dist = haversine(centerLat, centerLng, plain.latitude, plain.longitude);
          return { plain, distance: dist };
        })
        .filter((x) => {
          // if radius requested, filter out pets without coords or outside radius
          if (hasRadius) {
            if (x.distance == null) return false;
            return x.distance <= radiusKm;
          }
          return true;
        })
        .sort((a, b) => {
          if (a.distance == null && b.distance == null) return 0;
          if (a.distance == null) return 1;
          if (b.distance == null) return -1;
          return a.distance - b.distance;
        })
        .map((x) => {
          x.plain.distance = x.distance;
          return x.plain;
        });

      const total = petsWithDistance.length;
      const pageSlice = petsWithDistance.slice(offset, offset + limit);
      res.setHeader('X-Total-Count', String(total));
      return res.json(toPetDtoList(pageSlice));
    }

    // no center coords: paginate the raw list
    const total = pets.length;
    const pageSlice = pets.slice(offset, offset + limit);
    res.setHeader('X-Total-Count', String(total));
    return res.json(toPetDtoList(pageSlice));
  } catch (err) {
    console.error(err);
    return res.status(500).json({ error: 'Server error' });
  }
});

router.post('/', async (req, res) => {
  try {
    const token = getTokenFromRequest(req);
    if (!token) {
      return res.status(401).json({ error: 'Unauthorized' });
    }

    const payload = verifyToken(token);
    const contentType = req.headers['content-type'] || '';
    let data;

    if (contentType.includes('multipart/form-data')) {
      const { fields, uploaded } = await parseMultipart(req);
      data = createSchema.parse({
        ...normalizeFields(fields),
        mainPhoto: uploaded.mainPhoto,
        additionalPhotos: uploaded.additionalPhotos,
      });
    } else {
      data = createSchema.parse(req.body || {});
    }

    const sequelize = await ensureDatabase();
    const User = initUserModel(sequelize);
    const Pet = initPetModel(sequelize);

    User.hasMany(Pet, { foreignKey: 'ownerId' });
    Pet.belongsTo(User, { foreignKey: 'ownerId' });

    const pet = await Pet.create({
      ownerId: payload.id,
      name: data.name,
      species: data.species,
      breed: data.breed || null,
      sex: data.sex || null,
      ageMonths: data.ageMonths ?? data.age ?? null,
      description: data.description ?? data.bio ?? null,
      latitude: data.latitude ?? null,
      longitude: data.longitude ?? null,
      city: data.city || null,
      state: data.state || null,
      mainPhoto: data.mainPhoto || null,
      additionalPhotos: data.additionalPhotos || [],
    });

    return res.status(201).json(toPetDto(pet));
  } catch (err) {
    if (err.name === 'ZodError') {
      return res.status(400).json({ error: 'Invalid input', details: err.errors });
    }
    if (err.name === 'JsonWebTokenError' || err.name === 'TokenExpiredError') {
      return res.status(401).json({ error: 'Invalid or expired token' });
    }
    console.error(err);
    return res.status(500).json({ error: 'Server error' });
  }
});

router.get('/:id', async (req, res) => {
  const petId = Number(req.params.id);
  if (!petId) {
    return res.status(400).json({ error: 'Invalid id' });
  }

  const sequelize = await ensureDatabase();
  const Pet = initPetModel(sequelize);
  const pet = await Pet.findByPk(petId);
  if (!pet) return res.status(404).json({ error: 'Pet not found' });
  return res.json(toPetDto(pet));
});

router.put('/:id', async (req, res) => {
  try {
    const petId = Number(req.params.id);
    if (!petId) {
      return res.status(400).json({ error: 'Invalid id' });
    }

    const token = getTokenFromRequest(req);
    if (!token) {
      return res.status(401).json({ error: 'Unauthorized' });
    }

    const payload = verifyToken(token);
    const contentType = req.headers['content-type'] || '';
    let data;

    if (contentType.includes('multipart/form-data')) {
      const { fields, uploaded } = await parseMultipart(req);
      data = updateSchema.parse({
        ...normalizeFields(fields),
        mainPhoto: uploaded.mainPhoto,
        additionalPhotos: uploaded.additionalPhotos,
      });
    } else {
      data = updateSchema.parse(req.body || {});
    }

    const sequelize = await ensureDatabase();
    const User = initUserModel(sequelize);
    const Pet = initPetModel(sequelize);

    User.hasMany(Pet, { foreignKey: 'ownerId' });
    Pet.belongsTo(User, { foreignKey: 'ownerId' });

    const pet = await Pet.findByPk(petId);
    if (!pet) return res.status(404).json({ error: 'Pet not found' });
    if (pet.ownerId !== payload.id) {
      return res.status(403).json({ error: 'Forbidden' });
    }

    await pet.update({
      ...data,
      latitude: data.latitude ?? pet.latitude,
      longitude: data.longitude ?? pet.longitude,
      breed: data.breed ?? pet.breed,
      sex: data.sex ?? pet.sex,
      ageMonths: data.ageMonths ?? data.age ?? pet.ageMonths,
      description: data.description ?? data.bio ?? pet.description,
      city: data.city ?? pet.city,
      state: data.state ?? pet.state,
      mainPhoto: data.mainPhoto ?? pet.mainPhoto,
      additionalPhotos: data.additionalPhotos ?? pet.additionalPhotos,
    });

    return res.json(toPetDto(pet));
  } catch (err) {
    if (err.name === 'ZodError') {
      return res.status(400).json({ error: 'Invalid input', details: err.errors });
    }
    if (err.name === 'JsonWebTokenError' || err.name === 'TokenExpiredError') {
      return res.status(401).json({ error: 'Invalid or expired token' });
    }
    console.error(err);
    return res.status(500).json({ error: 'Server error' });
  }
});

router.delete('/:id', async (req, res) => {
  try {
    const petId = Number(req.params.id);
    if (!petId) {
      return res.status(400).json({ error: 'Invalid id' });
    }

    const token = getTokenFromRequest(req);
    if (!token) {
      return res.status(401).json({ error: 'Unauthorized' });
    }

    const payload = verifyToken(token);
    const sequelize = await ensureDatabase();
    const Pet = initPetModel(sequelize);

    const pet = await Pet.findByPk(petId);
    if (!pet) return res.status(404).json({ error: 'Pet not found' });
    if (pet.ownerId !== payload.id) {
      return res.status(403).json({ error: 'Forbidden' });
    }

    await pet.destroy();
    return res.status(204).send();
  } catch (err) {
    return res.status(401).json({ error: 'Invalid or expired token' });
  }
});

module.exports = router;
