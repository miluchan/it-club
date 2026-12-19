const test = require('node:test');
const assert = require('node:assert');
process.env.DATABASE_URL = 'postgres://local/test?sslmode=disable';
process.env.CLUB_PASSWORD = 'secret123';
const { run } = require('../src/handlers');
const db = require('../src/db');
test.after(() => { db.getPool().end(); setTimeout(() => process.exit(process.exitCode || 0), 50); });

test('知識庫', async () => {
  await db.getPool().query('DROP SCHEMA public CASCADE; CREATE SCHEMA public');
  const call = (method, query, body, cookie) => run('docs', { method, query, body, headers: { cookie } });
  assert.strictEqual((await call('GET', {})).status, 401);
  assert.strictEqual((await run('login', { method: 'POST', body: { password: 'wrong' }, headers: {} })).status, 401);
  const lg = await run('login', { method: 'POST', body: { password: 'secret123' }, headers: {} });
  assert.strictEqual(lg.status, 200);
  const ck = lg.headers['Set-Cookie'].split(';')[0];
  assert.strictEqual((await call('GET', {}, {}, 'club_t=1.bad')).status, 401);
  let r = await call('POST', {}, { subject: '退休理財', body: '內文', createdBy: '老王', cat: '03', paths: ['https://a.tw/x.pdf', ' ', 'b.jpg'] }, ck);
  assert.strictEqual(r.status, 200, JSON.stringify(r.data));
  const yy = db.taipeiToday().slice(2, 4);
  assert.strictEqual(r.data.no, `${yy}001`);
  r = await call('POST', {}, { subject: '健康', body: 'x', createdBy: '老李', cat: 'zz', paths: [] }, ck);
  assert.strictEqual(r.data.no, `${yy}002`);
  assert.strictEqual((await call('POST', {}, { subject: '', body: 'x' }, ck)).status, 400);
  assert.strictEqual((await call('POST', {}, { subject: 'a'.repeat(31), body: 'x' }, ck)).status, 400);
  const today = db.taipeiToday().replace(/-/g, '.');
  r = await call('GET', { s: today, e: today, c: '' }, {}, ck);
  assert.deepStrictEqual(r.data.map((d) => [d.no, d.cat, d.created_at, d.atts.map((a) => `${a.no}:${a.path}`)]),
    [[`${yy}002`, '99', today, []], [`${yy}001`, '03', today, [`${yy}001-1:https://a.tw/x.pdf`, `${yy}001-2:b.jpg`]]]);
  assert.strictEqual((await call('GET', { c: '03' }, {}, ck)).data.length, 1);
  r = await call('PUT', { no: `${yy}001` }, { subject: '退休理財2', body: '改', createdBy: '老王', cat: '03', paths: ['c.doc'] }, ck);
  assert.strictEqual(r.status, 200);
  r = await call('GET', {}, {}, ck);
  assert.deepStrictEqual(r.data.find((d) => d.no === `${yy}001`).atts.map((a) => a.no + a.path), [`${yy}001-1c.doc`]);
  assert.strictEqual((await call('PUT', { no: '99999' }, { subject: 'a', body: 'b' }, ck)).status, 404);
  assert.strictEqual((await call('DELETE', { no: `${yy}001` }, {}, ck)).status, 200);
  assert.strictEqual((await call('GET', {}, {}, ck)).data.length, 1);
  assert.strictEqual((await db.getPool().query('SELECT count(*)::int n FROM club_atts')).rows[0].n, 0, '附件一併刪除');
  // 刪除後序號不重複使用
  assert.strictEqual((await call('POST', {}, { subject: 'c', body: 'c' }, ck)).data.no, `${yy}003`);
});

test('登入狀態與登出', async () => {
  const st = await run('login', { method: 'GET', headers: {} });
  assert.deepStrictEqual(st.data, { authed: false });
  const lg = await run('login', { method: 'POST', body: { password: 'secret123' }, headers: {} });
  const ck = lg.headers['Set-Cookie'].split(';')[0];
  assert.deepStrictEqual((await run('login', { method: 'GET', headers: { cookie: ck } })).data, { authed: true });
  const lo = await run('login', { method: 'POST', body: { action: 'logout' }, headers: { cookie: ck } });
  assert.match(lo.headers['Set-Cookie'], /^club_t=; .*Max-Age=0/);
});
