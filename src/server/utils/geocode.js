const https = require('https');

function fetchJson(url, headers = {}) {
  return new Promise((resolve, reject) => {
    const opts = new URL(url);
    const req = https.request(
      {
        hostname: opts.hostname,
        path: opts.pathname + opts.search,
        method: 'GET',
        headers: Object.assign({ 'User-Agent': 'petfind-backend/1.0 (+https://example.com)' }, headers),
      },
      (res) => {
        let raw = '';
        res.setEncoding('utf8');
        res.on('data', (chunk) => (raw += chunk));
        res.on('end', () => {
          try {
            const json = JSON.parse(raw);
            resolve(json);
          } catch (err) {
            reject(err);
          }
        });
      }
    );

    req.on('error', (err) => reject(err));
    req.end();
  });
}

async function lookupCep(cep) {
  // normalize cep: numbers only
  if (!cep) return null;
  const cleaned = String(cep).replace(/[^0-9]/g, '');
  if (cleaned.length !== 8) return null;
  const url = `https://viacep.com.br/ws/${cleaned}/json/`;
  try {
    const data = await fetchJson(url);
    if (data && data.erro) return null;
    return {
      cep: cleaned,
      street: data.logradouro || null,
      neighborhood: data.bairro || null,
      city: data.localidade || null,
      state: data.uf || null,
    };
  } catch (err) {
    return null;
  }
}

async function geocodeAddress(address) {
  if (!address) return null;
  const q = encodeURIComponent(address);
  const url = `https://nominatim.openstreetmap.org/search?q=${q}&format=json&limit=1`;
  try {
    const res = await fetchJson(url, { 'Accept-Language': 'en' });
    if (!Array.isArray(res) || res.length === 0) return null;
    const first = res[0];
    return { latitude: Number(first.lat), longitude: Number(first.lon) };
  } catch (err) {
    return null;
  }
}

async function geocodeByCep(cep) {
  const info = await lookupCep(cep);
  if (!info) return null;
  const parts = [info.street, info.neighborhood, info.city, info.state, info.cep].filter(Boolean).join(', ');
  const coords = await geocodeAddress(parts);
  return { info, coords };
}

module.exports = { fetchJson, lookupCep, geocodeAddress, geocodeByCep };
