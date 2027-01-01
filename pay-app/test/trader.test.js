// AI Trader бүртгэл, нэвтрэлт, виртуал дансны хадгалалтын тест
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

test('trader accounts', async (t) => {
  const port = 3800 + Math.floor(Math.random() * 500), dir = fs.mkdtempSync(path.join(os.tmpdir(), 'eet-'));
  const app = spawn(process.execPath, ['src/server.js'], { env: { ...process.env, PORT: port, PUBLIC_URL: `http://localhost:${port}`,
    DATA_FILE: path.join(dir, 'o.json'), TRADER_ORIGINS: 'https://extraedu.mn', QPAY_USERNAME: '' } });
  t.after(() => app.kill());
  await new Promise((r) => app.stdout.once('data', r));
  const base = `http://localhost:${port}/api/trader`;
  const post = (u, b, tok) => fetch(base + u, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: 'https://extraedu.mn', ...(tok ? { Authorization: 'Bearer ' + tok } : {}) }, body: JSON.stringify(b) });

  // CORS preflight зөвхөн зөвшөөрсөн домэйнд
  const pre = await fetch(base + '/login', { method: 'OPTIONS', headers: { Origin: 'https://extraedu.mn' } });
  assert.equal(pre.headers.get('access-control-allow-origin'), 'https://extraedu.mn');
  const bad = await fetch(base + '/login', { method: 'OPTIONS', headers: { Origin: 'https://evil.example' } });
  assert.equal(bad.headers.get('access-control-allow-origin'), null);

  assert.equal((await post('/register', { name: 'Бат', phone: '9911', password: '12345678' })).status, 400);
  assert.equal((await post('/register', { name: 'Бат', phone: '99112233', password: 'short' })).status, 400);
  const r = await post('/register', { name: 'Бат Эрдэнэ', phone: '9911-2233', password: 'nuuts-ug-1' });
  assert.equal(r.status, 201);
  const { token, user } = await r.json();
  assert.equal(user.phone, '99****33'); assert.ok(token.length > 30);
  assert.equal((await post('/register', { name: 'Бат', phone: '99112233', password: 'nuuts-ug-2' })).status, 409);

  // Нууц үг файлд ил хадгалагдахгүй
  const raw = fs.readFileSync(path.join(dir, 'trader.json'), 'utf8');
  assert.ok(!raw.includes('nuuts-ug-1')); assert.ok(!raw.includes(token));

  assert.equal((await post('/login', { phone: '99112233', password: 'wrong-pass' })).status, 401);
  const l = await post('/login', { phone: '99112233', password: 'nuuts-ug-1' });
  assert.equal(l.status, 200);
  const tok2 = (await l.json()).token;

  assert.equal((await fetch(base + '/me')).status, 401);
  const state = { v: 1, start: 1000000, cash: 1020000, closed: [{ k: 'BTC', pl: 20000 }], summary: { ret: 2, trades: 1 } };
  const put = await fetch(base + '/state', { method: 'PUT', headers: { Authorization: 'Bearer ' + tok2, 'Content-Type': 'application/json' }, body: JSON.stringify({ state }) });
  assert.equal(put.status, 200);
  const me = await (await fetch(base + '/me', { headers: { Authorization: 'Bearer ' + token } })).json();
  assert.deepEqual(me.state, state);
  const lb = await (await fetch(base + '/leaderboard')).json();
  assert.deepEqual(lb, [{ name: 'Бат', ret: 2, trades: 1 }]);

  assert.equal((await post('/logout', {}, token)).status, 200);
  assert.equal((await fetch(base + '/me', { headers: { Authorization: 'Bearer ' + token } })).status, 401);

  // Олон буруу оролдлогын дараа түгжинэ
  for (let i = 0; i < 10; i++) await post('/login', { phone: '99112233', password: 'x' + i });
  assert.equal((await post('/login', { phone: '99112233', password: 'nuuts-ug-1' })).status, 429);
});
