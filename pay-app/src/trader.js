// AI Trader-ийн хэрэглэгчийн бүртгэл, нэвтрэлт, виртуал дансны хадгалалт.
// Бодит мөнгө хүлээж авахгүй, бодит захиалга илгээхгүй: зөвхөн виртуал үлдэгдэл, арилжааны түүх хадгална.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

const TOKEN_DAYS = 30;
const MAX_STATE = 80_000; // байт
const sha = (s) => crypto.createHash('sha256').update(s).digest('hex');

function createDb(file) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  let db = { users: [], sessions: [] };
  if (fs.existsSync(file)) db = JSON.parse(fs.readFileSync(file, 'utf8'));
  let pending = Promise.resolve();
  const save = () => { const tmp = file + '.tmp'; fs.writeFileSync(tmp, JSON.stringify(db)); fs.renameSync(tmp, file); };
  const tx = (fn) => { const run = pending.then(() => { const r = fn(db); save(); return r; }); pending = run.catch(() => {}); return run; };
  return { db, tx };
}

function hashPassword(pw, salt = crypto.randomBytes(16).toString('hex')) {
  const h = crypto.scryptSync(pw, salt, 64, { N: 16384, r: 8, p: 1 }).toString('hex');
  return `scrypt$${salt}$${h}`;
}
function checkPassword(pw, stored) {
  const [, salt, h] = String(stored).split('$');
  if (!salt || !h) return false;
  const a = Buffer.from(hashPassword(pw, salt).split('$')[2], 'hex'), b = Buffer.from(h, 'hex');
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

// Нэвтрэх оролдлогыг хязгаарлах: 15 минутад 10 удаа (утас + IP тус бүр)
const attempts = new Map();
function limited(key) {
  const now = Date.now(), a = (attempts.get(key) || []).filter((t) => now - t < 15 * 60e3);
  attempts.set(key, a);
  return a.length >= 10;
}
const hit = (key) => attempts.get(key)?.push(Date.now()) ?? attempts.set(key, [Date.now()]);

export function createTrader({ file, origins }) {
  const { db, tx } = createDb(file);
  const allowed = new Set(origins);

  function cors(req) {
    const o = req.headers.origin;
    if (!o || !allowed.has(o)) return {};
    return { 'Access-Control-Allow-Origin': o, 'Vary': 'Origin', 'Access-Control-Allow-Headers': 'Content-Type, Authorization',
      'Access-Control-Allow-Methods': 'GET, POST, PUT, OPTIONS', 'Access-Control-Max-Age': '600' };
  }
  function userFrom(req) {
    const [scheme, tok] = (req.headers.authorization || '').split(' ');
    if (scheme !== 'Bearer' || !tok) return null;
    const s = db.sessions.find((x) => x.hash === sha(tok) && Date.parse(x.expires) > Date.now());
    return s ? db.users.find((u) => u.id === s.userId) : null;
  }
  async function newSession(user) {
    const token = crypto.randomBytes(32).toString('base64url');
    const now = Date.now();
    await tx((d) => {
      d.sessions = d.sessions.filter((s) => Date.parse(s.expires) > now);
      d.sessions.push({ hash: sha(token), userId: user.id, expires: new Date(now + TOKEN_DAYS * 864e5).toISOString() });
    });
    return token;
  }
  const pub = (u) => ({ id: u.id, name: u.name, phone: u.phone.slice(0, 2) + '****' + u.phone.slice(6), createdAt: u.createdAt, state: u.state || null });

  // handle(req, res, { url, send, readJson, ip }) → true бол хүсэлтийг энд боловсруулсан
  return async function handle(req, res, { url, send, readJson, ip }) {
    const p = url.pathname, m = req.method;
    if (!p.startsWith('/api/trader/')) return false;
    const h = cors(req);
    const reply = (status, body) => send(res, status, body, { ...h, 'Cache-Control': 'no-store' });
    if (m === 'OPTIONS') { res.writeHead(204, h); res.end(); return true; }

    if (m === 'POST' && p === '/api/trader/register') {
      const b = await readJson(req);
      const name = String(b.name || '').trim().slice(0, 60);
      const phone = String(b.phone || '').replace(/\D/g, '');
      const pw = String(b.password || '');
      if (name.length < 2) return reply(400, { error: 'Нэрээ оруулна уу' }), true;
      if (!/^\d{8}$/.test(phone)) return reply(400, { error: 'Утасны дугаар 8 оронтой байх ёстой' }), true;
      if (pw.length < 8) return reply(400, { error: 'Нууц үг дор хаяж 8 тэмдэгт байна' }), true;
      if (limited('reg:' + ip)) return reply(429, { error: 'Хэт олон оролдлого. 15 минутын дараа дахин оролдоно уу.' }), true;
      hit('reg:' + ip);
      if (db.users.some((u) => u.phone === phone)) return reply(409, { error: 'Энэ дугаараар бүртгэл үүссэн байна. Нэвтэрнэ үү.' }), true;
      const user = { id: crypto.randomUUID(), name, phone, pw: hashPassword(pw), createdAt: new Date().toISOString(), state: null };
      await tx((d) => { d.users.push(user); });
      return reply(201, { token: await newSession(user), user: pub(user) }), true;
    }

    if (m === 'POST' && p === '/api/trader/login') {
      const b = await readJson(req);
      const phone = String(b.phone || '').replace(/\D/g, '');
      const k1 = 'login:' + phone, k2 = 'loginip:' + ip;
      if (limited(k1) || limited(k2)) return reply(429, { error: 'Хэт олон оролдлого. 15 минутын дараа дахин оролдоно уу.' }), true;
      const user = db.users.find((u) => u.phone === phone);
      if (!user || !checkPassword(String(b.password || ''), user.pw)) { hit(k1); hit(k2); return reply(401, { error: 'Утас эсвэл нууц үг буруу байна' }), true; }
      return reply(200, { token: await newSession(user), user: pub(user) }), true;
    }

    if (m === 'GET' && p === '/api/trader/leaderboard') {
      const rows = db.users.filter((u) => u.state?.summary?.trades > 0).map((u) => ({
        name: u.name.split(/\s+/)[0].slice(0, 20), ret: Number(u.state.summary.ret) || 0, trades: u.state.summary.trades | 0,
      })).sort((a, b) => b.ret - a.ret).slice(0, 10);
      return reply(200, rows), true;
    }

    const user = userFrom(req);
    if (!user) return reply(401, { error: 'Нэвтрэх шаардлагатай' }), true;

    if (m === 'GET' && p === '/api/trader/me') return reply(200, pub(user)), true;

    if (m === 'POST' && p === '/api/trader/logout') {
      const tok = (req.headers.authorization || '').split(' ')[1];
      await tx((d) => { d.sessions = d.sessions.filter((s) => s.hash !== sha(tok)); });
      return reply(200, { ok: true }), true;
    }

    if (m === 'PUT' && p === '/api/trader/state') {
      const b = await readJson(req);
      const raw = JSON.stringify(b.state ?? null);
      if (raw.length > MAX_STATE) return reply(413, { error: 'Өгөгдөл хэт том' }), true;
      await tx((d) => { const u = d.users.find((x) => x.id === user.id); if (u) { u.state = b.state; u.updatedAt = new Date().toISOString(); } });
      return reply(200, { ok: true }), true;
    }
    return reply(404, { error: 'Not found' }), true;
  };
}
