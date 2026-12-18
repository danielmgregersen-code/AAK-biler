// HTTP-server: serverer webappen (public/) og API'et (/api/...). Ingen eksterne afhængigheder.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { findRoute, HttpError } from './api.js';
import { userFromToken, ensureAdmin } from './auth.js';
import { DB_PATH } from './db.js';

const PUBLIC = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'public');
const PORT = Number(process.env.PORT) || 3000;
const SECURE = process.env.COOKIE_SECURE === '1';
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon', '.webmanifest': 'application/manifest+json', '.json': 'application/json' };

const SECURITY_HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'same-origin',
  'X-Frame-Options': 'DENY',
  'Content-Security-Policy': "default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; script-src 'self'; frame-ancestors 'none'",
};

function parseCookies(h = '') {
  const out = {};
  for (const part of h.split(';')) {
    const i = part.indexOf('=');
    if (i > 0) out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
  }
  return out;
}

async function readBody(req) {
  const chunks = [];
  let size = 0;
  for await (const c of req) {
    size += c.length;
    if (size > 1_000_000) throw new HttpError(413, 'For stor forespørgsel');
    chunks.push(c);
  }
  if (!chunks.length) return {};
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8')); }
  catch { throw new HttpError(400, 'Ugyldig JSON'); }
}

function serveStatic(req, res, pathname) {
  let file = path.normalize(path.join(PUBLIC, pathname));
  if (!file.startsWith(PUBLIC)) { res.writeHead(403); return res.end(); }
  if (!fs.existsSync(file) || fs.statSync(file).isDirectory()) file = path.join(PUBLIC, 'index.html');
  const ext = path.extname(file);
  res.writeHead(200, {
    ...SECURITY_HEADERS,
    'Content-Type': TYPES[ext] || 'application/octet-stream',
    'Cache-Control': ext === '.html' ? 'no-cache' : 'public, max-age=300',
  });
  fs.createReadStream(file).pipe(res);
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost');
  const cookies = [];
  res.setCookie = (name, value, maxAge) =>
    cookies.push(`${name}=${encodeURIComponent(value)}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${maxAge}${SECURE ? '; Secure' : ''}`);
  let sent = false;
  res.raw = (status, body, headers) => {
    sent = true;
    res.writeHead(status, { ...SECURITY_HEADERS, ...headers, ...(cookies.length ? { 'Set-Cookie': cookies } : {}) });
    res.end(body);
  };
  const json = (status, data) => res.raw(status, JSON.stringify(data ?? null), { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });

  if (!url.pathname.startsWith('/api/')) return serveStatic(req, res, url.pathname);

  try {
    const r = findRoute(req.method, url.pathname);
    if (!r) throw new HttpError(404, 'Ukendt adresse');
    // Beskyttelse mod CSRF: skrivende kald skal være JSON fra samme side.
    if (req.method !== 'GET' && !(req.headers['content-type'] || '').includes('application/json'))
      throw new HttpError(415, 'Forventede JSON');
    const token = parseCookies(req.headers.cookie).sid;
    const user = userFromToken(token);
    if (!r.public && !user) throw new HttpError(401, 'Du er ikke logget ind');
    if (r.admin && user.role !== 'admin') throw new HttpError(403, 'Kun for administratorer');
    const body = req.method === 'GET' ? {} : await readBody(req);
    const out = await r.handler({ req, res, user, token, params: r.params, query: url.searchParams, body });
    if (!sent) json(200, out);
  } catch (e) {
    if (e instanceof HttpError) return json(e.status, { fejl: e.message });
    console.error(e);
    json(500, { fejl: 'Der skete en fejl på serveren' });
  }
});

const pin = ensureAdmin();
if (pin) console.log(`\n  Oprettede brugeren "Administrator" med PIN-kode ${pin}. Skift den under Administration → Brugere.\n`);
server.listen(PORT, () => console.log(`AAK Biler kører på http://localhost:${PORT}  (database: ${DB_PATH})`));
