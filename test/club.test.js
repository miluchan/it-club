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
  let r = await call('POST', {}, { subject: '退休理財', body: '內文', createdBy: '老王', cat: '03' }, ck);
  assert.strictEqual(r.status, 200, JSON.stringify(r.data));
  const yy = db.taipeiToday().slice(2, 4);
  assert.strictEqual(r.data.no, `${yy}001`);
  r = await call('POST', {}, { subject: '健康', body: 'x', createdBy: '老李', cat: 'zz', paths: [] }, ck);
  assert.strictEqual(r.data.no, `${yy}002`);
  assert.strictEqual((await call('POST', {}, { subject: '', body: 'x' }, ck)).status, 400);
  assert.strictEqual((await call('POST', {}, { subject: 'a'.repeat(31), body: 'x' }, ck)).status, 400);
  // 附件上傳
  const up = (doc, name, buf, mime) => run('files', { method: 'POST', query: { doc }, body: { name, mime, data: buf.toString('base64') }, headers: { cookie: ck } });
  r = await up(`${yy}001`, 'x.pdf', Buffer.from('%PDF-1.4 test'), 'application/pdf');
  assert.deepStrictEqual(r.data, { no: `${yy}001-1`, name: 'x.pdf', size: 13 });
  r = await up(`${yy}001`, '../照片.JPG', Buffer.from([0xff, 0xd8, 0xff, 0x00, 0x01]), 'image/jpeg');
  assert.strictEqual(r.data.name, '.._照片.JPG');
  assert.strictEqual((await up(`${yy}001`, 'big.bin', Buffer.alloc(3 * 1024 * 1024 + 1), '')).status, 413);
  assert.strictEqual((await up('99999', 'a.txt', Buffer.from('a'), '')).status, 404);
  assert.strictEqual((await run('files', { method: 'POST', query: { doc: `${yy}001` }, body: { name: 'a.txt', data: 'x' }, headers: {} })).status, 401);
  const today = db.taipeiToday().replace(/-/g, '.');
  r = await call('GET', { s: today, e: today, c: '' }, {}, ck);
  assert.deepStrictEqual(r.data.map((d) => [d.no, d.cat, d.created_at, d.atts.map((a) => `${a.no}:${a.name}`)]),
    [[`${yy}002`, '99', today, []], [`${yy}001`, '03', today, [`${yy}001-1:x.pdf`, `${yy}001-2:.._照片.JPG`]]]);
  assert.ok(r.data.every((d) => d.atts.every((a) => a.data === undefined)), '查詢不帶檔案內容');
  // 開啟檔案：PDF inline、圖片 inline（含 sandbox CSP）、下載模式、其他類型一律下載
  let f = await run('files', { method: 'GET', query: { no: `${yy}001-1` }, headers: { cookie: ck } });
  assert.strictEqual(f.raw.toString(), '%PDF-1.4 test');
  assert.strictEqual(f.headers['Content-Type'], 'application/pdf');
  assert.match(f.headers['Content-Disposition'], /^inline; filename="x.pdf"/);
  f = await run('files', { method: 'GET', query: { no: `${yy}001-2` }, headers: { cookie: ck } });
  assert.deepStrictEqual([...f.raw], [0xff, 0xd8, 0xff, 0x00, 0x01]);
  assert.match(f.headers['Content-Disposition'], /filename\*=UTF-8''\.\._%E7%85%A7%E7%89%87\.JPG/);
  assert.match(f.headers['Content-Security-Policy'], /sandbox/);
  f = await run('files', { method: 'GET', query: { no: `${yy}001-2`, dl: '1' }, headers: { cookie: ck } });
  assert.strictEqual(f.headers['Content-Type'], 'application/octet-stream');
  await up(`${yy}002`, 'evil.html', Buffer.from('<script>alert(1)</script>'), 'text/html');
  f = await run('files', { method: 'GET', query: { no: `${yy}002-1` }, headers: { cookie: ck } });
  assert.deepStrictEqual([f.headers['Content-Type'], f.headers['Content-Disposition'].split(';')[0]], ['application/octet-stream', 'attachment']);
  assert.strictEqual((await run('files', { method: 'GET', query: { no: `${yy}002-1` }, headers: {} })).status, 401);
  assert.strictEqual((await call('GET', { c: '03' }, {}, ck)).data.length, 1);
  // 修改：移除第 1 個附件，保留第 2 個；新上傳的編號接續（不重用）
  r = await call('PUT', { no: `${yy}001` }, { subject: '退休理財2', body: '改', createdBy: '老王', cat: '03', removeAtts: [`${yy}001-1`] }, ck);
  assert.strictEqual(r.status, 200);
  await up(`${yy}001`, 'c.txt', Buffer.from('中文內容'), 'text/plain');
  r = await call('GET', {}, {}, ck);
  assert.deepStrictEqual(r.data.find((d) => d.no === `${yy}001`).atts.map((a) => `${a.no}:${a.name}`), [`${yy}001-2:.._照片.JPG`, `${yy}001-3:c.txt`]);
  f = await run('files', { method: 'GET', query: { no: `${yy}001-3` }, headers: { cookie: ck } });
  assert.deepStrictEqual([f.raw.toString(), f.headers['Content-Type']], ['中文內容', 'text/plain; charset=utf-8']);
  assert.strictEqual((await call('PUT', { no: '99999' }, { subject: 'a', body: 'b' }, ck)).status, 404);
  assert.strictEqual((await call('DELETE', { no: `${yy}001` }, {}, ck)).status, 200);
  assert.strictEqual((await call('GET', {}, {}, ck)).data.length, 1);
  assert.strictEqual((await db.getPool().query('SELECT count(*)::int n FROM club_atts WHERE doc_no = $1', [`${yy}001`])).rows[0].n, 0, '附件一併刪除');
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
