// QPay-г дуурайсан сервер ашиглан бүтэн урсгалыг шалгана: нэхэмжлэх → callback → төлөгдсөн.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const fake = { paid: false, tokenCalls: 0, invoices: [] };
const qpaySrv = http.createServer(async (req, res) => {
  let body = ''; for await (const c of req) body += c;
  const j = (o) => { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(o)); };
  if (req.url === '/v2/auth/token') {
    assert.equal(req.headers.authorization, 'Basic ' + Buffer.from('U:P').toString('base64'));
    fake.tokenCalls++; return j({ access_token: 'AT', refresh_token: 'RT', expires_in: 600, refresh_expires_in: 3600 });
  }
  assert.equal(req.headers.authorization, 'Bearer AT');
  if (req.url === '/v2/invoice') { const b = JSON.parse(body); fake.invoices.push(b);
    return j({ invoice_id: 'INV1', qr_text: 'qr', qr_image: 'iVBORw0KGgo=', qPay_shortUrl: 'https://s.qpay.mn/x', urls: [{ name: 'Khan', description: 'Хаан банк', logo: 'https://l', link: 'khanbank://q?x' }] }); }
  if (req.url === '/v2/payment/check') return j(fake.paid
    ? { count: 1, paid_amount: 200000, rows: [{ payment_id: 'P1', payment_status: 'PAID', payment_amount: '200000.00', payment_wallet: 'Khan' }] }
    : { count: 0, paid_amount: 0, rows: [] });
  res.writeHead(404); res.end();
});

test('QPay full flow', async (t) => {
  await new Promise((r) => qpaySrv.listen(0, r));
  const qport = qpaySrv.address().port, port = 3200 + Math.floor(Math.random() * 500);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ee-'));
  const app = spawn(process.execPath, ['src/server.js'], { env: { ...process.env, PORT: port, PUBLIC_URL: `http://localhost:${port}`,
    QPAY_BASE_URL: `http://localhost:${qport}`, QPAY_USERNAME: 'U', QPAY_PASSWORD: 'P', QPAY_INVOICE_CODE: 'CODE', DATA_FILE: path.join(dir, 'o.json') } });
  t.after(() => { app.kill(); qpaySrv.close(); });
  await new Promise((r) => app.stdout.once('data', r));
  const base = `http://localhost:${port}`;

  const o = await (await fetch(base + '/api/orders', { method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ courseId: 'german-a1-online', name: 'Тест', phone: '88001122' }) })).json();
  assert.equal(o.status, 'pending'); assert.equal(o.mock, false); assert.equal(o.bankUrls.length, 1);
  assert.equal(fake.invoices[0].amount, 200000); assert.equal(fake.invoices[0].invoice_code, 'CODE');
  const cb = new URL(fake.invoices[0].callback_url);

  // Буруу токентой callback татгалзана
  assert.equal((await fetch(`${base}/qpay/callback?order=${o.id}&t=bad`)).status, 404);
  // Төлөгдөөгүй үед callback ирсэн ч pending хэвээр
  await fetch(base + cb.pathname + cb.search);
  assert.equal((await (await fetch(`${base}/api/orders/${o.id}`)).json()).status, 'pending');
  // Төлөгдсөний дараа callback → paid
  fake.paid = true;
  assert.equal(await (await fetch(base + cb.pathname + cb.search)).text(), 'SUCCESS');
  const after = await (await fetch(`${base}/api/orders/${o.id}`)).json();
  assert.equal(after.status, 'paid');
  assert.equal(fake.tokenCalls, 1, 'token should be cached');
  // Тест горимын mock-pay жинхэнэ горимд хаалттай
  assert.equal((await fetch(`${base}/api/orders/${o.id}/mock-pay`, { method: 'POST' })).status, 404);
});
