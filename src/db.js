/**
 * 老IT人俱樂部 知識庫：資料存取（與住火系統共用 Neon 資料庫，資料表前綴 club_）
 */
let pool, ready;
class AppError extends Error { constructor(status, message) { super(message); this.status = status; } }
const dbUrl = () => process.env.DATABASE_URL || process.env.POSTGRES_URL || '';
function getPool() {
  if (!pool) {
    if (!dbUrl()) throw new AppError(503, '伺服器未設定 DATABASE_URL（請在 Vercel 把住火系統的 Neon 資料庫連到本專案）');
    const { Pool, types } = require('pg');
    types.setTypeParser(1082, (v) => v); // DATE → 'YYYY-MM-DD'
    const url = dbUrl();
    pool = new Pool({ connectionString: url, ssl: /sslmode=disable|localhost|127\.0\.0\.1/.test(url) ? false : { rejectUnauthorized: false }, max: 3 });
  }
  return pool;
}
const SCHEMA = `
CREATE TABLE IF NOT EXISTS club_docs (
  no          VARCHAR(8)   PRIMARY KEY,          -- 年(2碼)+流水號(3碼)，例 26001
  subject     VARCHAR(30)  NOT NULL,
  body        TEXT         NOT NULL CHECK (char_length(body) <= 1000),
  cat         CHAR(2)      NOT NULL DEFAULT '99',
  created_by  VARCHAR(10)  NOT NULL DEFAULT '',
  created_at  DATE         NOT NULL,
  updated_at  TIMESTAMPTZ  NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS club_docs_date ON club_docs (created_at);
CREATE TABLE IF NOT EXISTS club_atts (
  no      VARCHAR(12)  PRIMARY KEY,                 -- 序號-順序，例 26001-1
  doc_no  VARCHAR(8)   NOT NULL REFERENCES club_docs(no) ON DELETE CASCADE,
  path    VARCHAR(500) NOT NULL
);
CREATE INDEX IF NOT EXISTS club_atts_doc ON club_atts (doc_no);
CREATE TABLE IF NOT EXISTS club_seq (yy CHAR(2) PRIMARY KEY, last INT NOT NULL);
`;
/** 第一次使用時自動建表（可重複執行） */
async function ensure() {
  if (!ready) ready = getPool().query(SCHEMA).catch((e) => { ready = null; throw e; });
  return ready;
}
async function q(sql, args) { await ensure(); return (await getPool().query(sql, args)).rows; }
async function tx(fn) {
  await ensure();
  const c = await getPool().connect();
  try { await c.query('BEGIN'); const r = await fn(c); await c.query('COMMIT'); return r; }
  catch (e) { await c.query('ROLLBACK').catch(() => {}); throw e; }
  finally { c.release(); }
}
const taipeiToday = () => new Date(Date.now() + 8 * 3600000).toISOString().slice(0, 10);
const CATS = ['01', '02', '03', '04', '05', '06', '07', '08', '09', '10', '11', '12', '99'];
const dot = (d) => String(d).replace(/-/g, '.');
const dash = (d) => (/^\d{4}[.-]\d{2}[.-]\d{2}$/.test(String(d || '')) ? String(d).replace(/\./g, '-') : null);

/** 查詢：建立日期起迄、分類（關鍵字由畫面過濾） */
async function list(f) {
  const where = [], args = [];
  const add = (sql, v) => { args.push(v); where.push(sql.replace('?', `$${args.length}`)); };
  if (dash(f.s)) add('created_at >= ?', dash(f.s));
  if (dash(f.e)) add('created_at <= ?', dash(f.e));
  if (CATS.includes(f.c)) add('cat = ?', f.c);
  const docs = await q(`SELECT no, subject, body, cat, created_by, created_at FROM club_docs ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY no DESC LIMIT 1000`, args);
  if (!docs.length) return [];
  const atts = await q('SELECT no, doc_no, path FROM club_atts WHERE doc_no = ANY($1::varchar[]) ORDER BY doc_no, length(no), no', [docs.map((d) => d.no)]);
  const by = {};
  for (const a of atts) (by[a.doc_no] = by[a.doc_no] || []).push(a);
  return docs.map((d) => ({ ...d, created_at: dot(d.created_at), atts: by[d.no] || [] }));
}

function clean(b) {
  const s = String(b.subject ?? '').trim(), body = String(b.body ?? '').trim(), by = String(b.createdBy ?? '').trim();
  const cat = CATS.includes(String(b.cat)) ? String(b.cat) : '99';
  const paths = (Array.isArray(b.paths) ? b.paths : []).map((p) => String(p).trim()).filter(Boolean).slice(0, 20);
  if (!s || !body) throw new AppError(400, '請填寫主題與內文');
  if ([...s].length > 30 || [...body].length > 1000 || [...by].length > 10 || paths.some((p) => [...p].length > 500)) throw new AppError(400, '欄位超過長度限制');
  return { s, body, by, cat, paths };
}
async function save(b, no) {
  const x = clean(b);
  return tx(async (c) => {
    if (!no) {
      const yy = taipeiToday().slice(2, 4);
      const { rows: [r] } = await c.query('INSERT INTO club_seq (yy, last) VALUES ($1, 1) ON CONFLICT (yy) DO UPDATE SET last = club_seq.last + 1 RETURNING last', [yy]);
      no = `${yy}${String(r.last).padStart(3, '0')}`;
      await c.query('INSERT INTO club_docs (no, subject, body, cat, created_by, created_at) VALUES ($1, $2, $3, $4, $5, $6)', [no, x.s, x.body, x.cat, x.by, taipeiToday()]);
    } else {
      const { rows } = await c.query('UPDATE club_docs SET subject = $2, body = $3, cat = $4, created_by = $5, updated_at = now() WHERE no = $1 RETURNING no', [no, x.s, x.body, x.cat, x.by]);
      if (!rows.length) throw new AppError(404, '查無此序號');
      await c.query('DELETE FROM club_atts WHERE doc_no = $1', [no]);
    }
    for (const [i, p] of x.paths.entries()) await c.query('INSERT INTO club_atts (no, doc_no, path) VALUES ($1, $2, $3)', [`${no}-${i + 1}`, no, p]);
    return { ok: true, no };
  });
}
async function remove(no) {
  const r = await q('DELETE FROM club_docs WHERE no = $1 RETURNING no', [no]);
  if (!r.length) throw new AppError(404, '查無此序號');
  return { ok: true };
}
module.exports = { AppError, getPool, ensure, list, save, remove, taipeiToday };
