import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { createQPay } from './qpay.js';
import { createStore } from './store.js';
import { createTrader } from './trader.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PORT = Number(process.env.PORT || 3000);
const PUBLIC_URL = (process.env.PUBLIC_URL || `http://localhost:${PORT}`).replace(/\/$/, '');
const ADMIN_USER = process.env.ADMIN_USER || 'admin';
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || '';

const qpay = createQPay();
const DATA_FILE = process.env.DATA_FILE || path.join(ROOT, 'data', 'orders.json');
const store = createStore(DATA_FILE);
const trader = createTrader({
  file: process.env.TRADER_FILE || path.join(path.dirname(DATA_FILE), 'trader.json'),
  origins: (process.env.TRADER_ORIGINS || 'https://extraedu.mn,https://www.extraedu.mn').split(',').map((s) => s.trim()).filter(Boolean),
});
const loadCourses = () => JSON.parse(fs.readFileSync(path.join(ROOT, 'courses.json'), 'utf8'));

const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css',
  '.json': 'application/json', '.webmanifest': 'application/manifest+json', '.svg': 'image/svg+xml', '.png': 'image/png' };

function send(res, status, body, headers = {}) {
  const isObj = typeof body === 'object' && !Buffer.isBuffer(body);
  res.writeHead(status, { 'Content-Type': isObj ? 'application/json; charset=utf-8' : 'text/plain; charset=utf-8', ...headers });
  res.end(isObj ? JSON.stringify(body) : body);
}
function serveFile(res, rel) {
  const file = path.join(ROOT, 'public', rel);
  if (!file.startsWith(path.join(ROOT, 'public'))) return send(res, 404, 'Not found');
  fs.readFile(file, (err, buf) => err ? send(res, 404, 'Not found')
    : send(res, 200, buf, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream' }));
}
async function readJson(req) {
  let size = 0; const chunks = [];
  for await (const c of req) { size += c.length; if (size > 1e5) throw new Error('too large'); chunks.push(c); }
  const raw = Buffer.concat(chunks).toString();
  if (!raw) return {};
  try { return JSON.parse(raw); } catch { return Object.fromEntries(new URLSearchParams(raw)); }
}
function isAdmin(req) {
  if (!ADMIN_PASSWORD) return false;
  const [scheme, val] = (req.headers.authorization || '').split(' ');
  if (scheme !== 'Basic' || !val) return false;
  const given = Buffer.from(Buffer.from(val, 'base64').toString());
  const want = Buffer.from(`${ADMIN_USER}:${ADMIN_PASSWORD}`);
  return given.length === want.length && crypto.timingSafeEqual(given, want);
}
const newOrderNo = () => 'EE' + Date.now().toString(36).toUpperCase() + crypto.randomBytes(2).toString('hex').toUpperCase();

function publicOrder(o) {
  return {
    id: o.id, status: o.status, courseTitle: o.courseTitle, amount: o.amount, name: o.name,
    createdAt: o.createdAt, paidAt: o.paidAt, mock: o.mock,
    qrImage: o.qrImage, qrText: o.qrText, shortUrl: o.shortUrl, bankUrls: o.bankUrls || [],
  };
}

// ---- Төлбөр шалгах (callback болон polling хоёул үүгээр дамжина) ----
const lastCheck = new Map();
async function verifyPayment(order, { force = false } = {}) {
  if (order.status !== 'pending' || order.mock || !order.invoiceId) return order;
  const now = Date.now();
  if (!force && now - (lastCheck.get(order.id) || 0) < 4000) return order; // QPay руу хэт олон хүсэлт явуулахгүй
  lastCheck.set(order.id, now);
  const r = await qpay.checkPayment(order.invoiceId);
  const paidRows = (r.rows || []).filter((x) => x.payment_status === 'PAID');
  const paid = paidRows.reduce((s, x) => s + Number(x.payment_amount || 0), 0);
  if (paid >= order.amount) {
    return store.update(order.id, { status: 'paid', paidAt: new Date().toISOString(), paidAmount: paid,
      payments: paidRows.map((x) => ({ id: x.payment_id, amount: Number(x.payment_amount), wallet: x.payment_wallet })) });
  }
  return order;
}

function mockQr(text) {
  // Туршилтын горимд жинхэнэ QR биш, зөвхөн дүрслэл
  const h = crypto.createHash('sha256').update(text).digest();
  let cells = '';
  for (let y = 0; y < 21; y++) for (let x = 0; x < 21; x++) {
    const finder = (x < 7 && y < 7) || (x > 13 && y < 7) || (x < 7 && y > 13);
    const on = finder ? (x % 6 === 0 || y % 6 === 0 || (x % 7 > 1 && x % 7 < 5 && y % 7 > 1 && y % 7 < 5) || x === 20 || x === 14 || y === 20 || y === 14)
      : (h[(y * 21 + x) % 32] >> ((x + y) % 8)) & 1;
    if (on) cells += `<rect x="${x}" y="${y}" width="1" height="1"/>`;
  }
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="-2 -2 25 25"><rect x="-2" y="-2" width="25" height="25" fill="#fff"/><g fill="#070D2B">${cells}</g></svg>`;
  return 'data:image/svg+xml;base64,' + Buffer.from(svg).toString('base64');
}

// ---- Routes ----
async function handle(req, res) {
  const url = new URL(req.url, PUBLIC_URL);
  const p = url.pathname;
  const m = req.method;

  const ip = String(req.headers['x-forwarded-for'] || '').split(',')[0].trim() || req.socket.remoteAddress || '';
  if (await trader(req, res, { url, send, readJson, ip })) return;

  if (m === 'GET' && p === '/api/config') return send(res, 200, { mock: !qpay.enabled });
  if (m === 'GET' && p === '/api/courses') return send(res, 200, loadCourses().filter((c) => c.active));

  if (m === 'POST' && p === '/api/orders') {
    const b = await readJson(req);
    const course = loadCourses().find((c) => c.id === b.courseId && c.active);
    const name = String(b.name || '').trim().slice(0, 100);
    const phone = String(b.phone || '').replace(/\D/g, '');
    const email = String(b.email || '').trim().slice(0, 120);
    if (!course) return send(res, 400, { error: 'Сургалт олдсонгүй' });
    if (name.length < 2) return send(res, 400, { error: 'Нэрээ оруулна уу' });
    if (!/^\d{8}$/.test(phone)) return send(res, 400, { error: 'Утасны дугаар 8 оронтой байх ёстой' });
    if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return send(res, 400, { error: 'И-мэйл буруу байна' });

    const id = newOrderNo();
    const order = {
      id, status: 'pending', courseId: course.id, courseTitle: course.title, amount: course.price,
      name, phone, email, note: String(b.note || '').slice(0, 500),
      callbackToken: crypto.randomBytes(16).toString('hex'),
      createdAt: new Date().toISOString(), mock: !qpay.enabled,
    };
    if (qpay.enabled) {
      try {
        const inv = await qpay.createInvoice({
          orderNo: id, amount: order.amount,
          description: `EXTRA EDU ${course.title} - ${name} ${phone}`,
          callbackUrl: `${PUBLIC_URL}/qpay/callback?order=${id}&t=${order.callbackToken}`,
        });
        Object.assign(order, {
          invoiceId: inv.invoice_id, qrText: inv.qr_text, qrImage: inv.qr_image ? `data:image/png;base64,${inv.qr_image}` : null,
          shortUrl: inv.qPay_shortUrl,
          bankUrls: (inv.urls || []).map((u) => ({ name: u.description || u.name, logo: u.logo, link: u.link })),
        });
      } catch (e) {
        console.error('[qpay] invoice error', e.message);
        return send(res, 502, { error: 'QPay нэхэмжлэх үүсгэж чадсангүй. Түр хүлээгээд дахин оролдоно уу.' });
      }
    } else {
      order.qrText = `MOCK:${id}:${order.amount}`;
      order.qrImage = mockQr(order.qrText);
    }
    await store.insert(order);
    console.log(`[order] ${id} ${course.id} ${order.amount}₮ ${order.mock ? '(mock)' : ''}`);
    return send(res, 201, publicOrder(order));
  }

  let mm;
  if (m === 'GET' && (mm = p.match(/^\/api\/orders\/([A-Z0-9]+)$/))) {
    let o = store.get(mm[1]);
    if (!o) return send(res, 404, { error: 'Захиалга олдсонгүй' });
    try { o = await verifyPayment(o); } catch (e) { console.error('[qpay] check error', e.message); }
    return send(res, 200, publicOrder(o));
  }

  if (m === 'POST' && (mm = p.match(/^\/api\/orders\/([A-Z0-9]+)\/mock-pay$/))) {
    const o = store.get(mm[1]);
    if (!o || !o.mock || qpay.enabled) return send(res, 404, { error: 'Not found' });
    const u = await store.update(o.id, { status: 'paid', paidAt: new Date().toISOString(), paidAmount: o.amount });
    return send(res, 200, publicOrder(u));
  }

  // QPay төлбөр төлөгдсөний дараа энд дуудна. Callback-д итгэхгүй, заавал /payment/check-ээр баталгаажуулна.
  if (p === '/qpay/callback') {
    const o = store.get(url.searchParams.get('order') || '');
    if (!o || url.searchParams.get('t') !== o.callbackToken) return send(res, 404, 'Not found');
    try { await verifyPayment(o, { force: true }); } catch (e) { console.error('[qpay] callback check error', e.message); }
    return send(res, 200, 'SUCCESS');
  }

  // ---- Админ ----
  if (p.startsWith('/admin') || p.startsWith('/api/admin')) {
    if (!isAdmin(req)) return send(res, 401, 'Нэвтрэх шаардлагатай', { 'WWW-Authenticate': 'Basic realm="EXTRA EDU admin", charset="UTF-8"' });
    if (m === 'GET' && p === '/admin') return serveFile(res, 'admin.html');
    if (m === 'GET' && p === '/api/admin/orders') return send(res, 200, store.all().map(({ qrImage, callbackToken, bankUrls, ...o }) => o));
    if (m === 'GET' && p === '/api/admin/orders.csv') {
      const cols = ['id', 'createdAt', 'status', 'paidAt', 'courseTitle', 'amount', 'name', 'phone', 'email', 'note'];
      const esc = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;
      const csv = '﻿' + [cols.join(','), ...store.all().map((o) => cols.map((c) => esc(o[c])).join(','))].join('\n');
      return send(res, 200, csv, { 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': 'attachment; filename="extraedu-orders.csv"' });
    }
    if (m === 'POST' && (mm = p.match(/^\/api\/admin\/orders\/([A-Z0-9]+)\/check$/))) {
      const o = store.get(mm[1]);
      if (!o) return send(res, 404, { error: 'not found' });
      try { return send(res, 200, await verifyPayment(o, { force: true })); }
      catch (e) { return send(res, 502, { error: e.message }); }
    }
  }

  // ---- Статик ----
  if (m === 'GET') {
    if (p === '/' ) return serveFile(res, 'index.html');
    if (/^\/pay\/[A-Z0-9]+$/.test(p)) return serveFile(res, 'pay.html');
    return serveFile(res, p.slice(1));
  }
  send(res, 404, 'Not found');
}

const server = http.createServer((req, res) => {
  handle(req, res).catch((e) => { console.error(e); if (!res.headersSent) send(res, 500, { error: 'Серверийн алдаа' }); });
});
server.listen(PORT, () => {
  console.log(`EXTRA EDU pay → ${PUBLIC_URL} (QPay: ${qpay.enabled ? 'идэвхтэй' : 'ТУРШИЛТЫН ГОРИМ'})`);
  if (!ADMIN_PASSWORD) console.warn('ADMIN_PASSWORD тохируулаагүй тул /admin хаалттай байна.');
});

// Тодорхой хугацаанд хүлээгдэж буй захиалгуудыг QPay-аас шалгах (callback ирээгүй тохиолдолд)
if (qpay.enabled) setInterval(() => {
  const cutoff = Date.now() - 24 * 3600e3;
  for (const o of store.all()) if (o.status === 'pending' && Date.parse(o.createdAt) > cutoff)
    verifyPayment(o).catch((e) => console.error('[qpay] sweep', o.id, e.message));
}, 60_000).unref();
