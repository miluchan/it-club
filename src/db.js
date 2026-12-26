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
  no          VARCHAR(12)  PRIMARY KEY,             -- 序號-順序，例 26001-1
  doc_no      VARCHAR(8)   NOT NULL REFERENCES club_docs(no) ON DELETE CASCADE,
  path        VARCHAR(500),                         -- 舊版：檔名／路徑／網址（v1.2 起改存檔案本身）
  name        VARCHAR(200),                         -- 原始檔名
  mime        VARCHAR(100),
  size        INT,
  data        BYTEA,                                -- 檔案內容（每檔上限 3 MB）
  created_at  TIMESTAMPTZ  DEFAULT now()
);
CREATE INDEX IF NOT EXISTS club_atts_doc ON club_atts (doc_no);
-- v1.0／v1.1 建立的表補欄位
ALTER TABLE club_atts ADD COLUMN IF NOT EXISTS name VARCHAR(200);
ALTER TABLE club_atts ADD COLUMN IF NOT EXISTS mime VARCHAR(100);
ALTER TABLE club_atts ADD COLUMN IF NOT EXISTS size INT;
ALTER TABLE club_atts ADD COLUMN IF NOT EXISTS data BYTEA;
ALTER TABLE club_atts ADD COLUMN IF NOT EXISTS created_at TIMESTAMPTZ DEFAULT now();
ALTER TABLE club_atts ALTER COLUMN path DROP NOT NULL;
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
const CATS = ['01', '02', '03', '04', '05', '06', '07', '08', '09', '10', '11', '12', '13', '14', '15', '16', '17', '99'];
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
  const atts = (await q('SELECT no, doc_no, path, name, mime, size FROM club_atts WHERE doc_no = ANY($1::varchar[]) ORDER BY doc_no, length(no), no', [docs.map((d) => d.no)]))
    .map((a) => ({ ...a, size: a.size === null ? null : Number(a.size) }));
  const by = {};
  for (const a of atts) (by[a.doc_no] = by[a.doc_no] || []).push(a);
  return docs.map((d) => ({ ...d, created_at: dot(d.created_at), atts: by[d.no] || [] }));
}

function clean(b) {
  const s = String(b.subject ?? '').trim(), body = String(b.body ?? '').trim(), by = String(b.createdBy ?? '').trim();
  const cat = CATS.includes(String(b.cat)) ? String(b.cat) : '99';
  const remove = (Array.isArray(b.removeAtts) ? b.removeAtts : []).map(String).filter((x) => /^\d+-\d+$/.test(x)).slice(0, 50);
  if (!s || !body) throw new AppError(400, '請填寫主題與內文');
  if ([...s].length > 30 || [...body].length > 1000 || [...by].length > 10) throw new AppError(400, '欄位超過長度限制');
  return { s, body, by, cat, remove };
}
async function save(b, no) {
  const x = clean(b);
  return tx(async (c) => {
    if (!no) {
      const yy = taipeiToday().slice(2, 4);
      const { rows: [r] } = await c.query('INSERT INTO club_seq (yy, last) VALUES ($1, 1) ON CONFLICT (yy) DO UPDATE SET last = club_seq.last + 1 RETURNING last', [yy]);
      // 防呆：若有匯入的舊資料號碼比流水號大，從最大號接續
      const { rows: [mx] } = await c.query(`SELECT COALESCE(max(substr(no, 3)::int), 0) AS m FROM club_docs WHERE no LIKE $1 AND no ~ '^[0-9]+$'`, [`${yy}%`]);
      let last = Number(r.last);
      if (Number(mx.m) >= last) { last = Number(mx.m) + 1; await c.query('UPDATE club_seq SET last = $2 WHERE yy = $1', [yy, last]); }
      no = `${yy}${String(last).padStart(3, '0')}`;
      await c.query('INSERT INTO club_docs (no, subject, body, cat, created_by, created_at) VALUES ($1, $2, $3, $4, $5, $6)', [no, x.s, x.body, x.cat, x.by, taipeiToday()]);
    } else {
      const { rows } = await c.query('UPDATE club_docs SET subject = $2, body = $3, cat = $4, created_by = $5, updated_at = now() WHERE no = $1 RETURNING no', [no, x.s, x.body, x.cat, x.by]);
      if (!rows.length) throw new AppError(404, '查無此序號');
      if (x.remove.length) await c.query('DELETE FROM club_atts WHERE doc_no = $1 AND no = ANY($2::varchar[])', [no, x.remove]);
    }
    return { ok: true, no };
  });
}
// ── 附件檔案 ──
const MAX_FILE = 3 * 1024 * 1024; // 每檔 3 MB（Vercel 單次請求上限 4.5 MB，Base64 會放大約 1/3）
const MAX_FILES = 10;
/** 上傳一個附件到指定文件：{ name, mime, data: base64 } */
async function addFile(docNo, f) {
  const name = String(f.name || '').replace(/[\\/\u0000-\u001f\u007f]/g, '_').trim().slice(-200);
  if (!name) throw new AppError(400, '缺少檔名');
  const b64 = String(f.data || '');
  if (!/^[A-Za-z0-9+/=\s]*$/.test(b64)) throw new AppError(400, '檔案內容格式錯誤');
  const buf = Buffer.from(b64, 'base64');
  if (!buf.length) throw new AppError(400, '檔案是空的');
  if (buf.length > MAX_FILE) throw new AppError(413, `「${name}」超過 3 MB 上限`);
  const mime = String(f.mime || 'application/octet-stream').slice(0, 100);
  return tx(async (c) => {
    const { rows: [d] } = await c.query('SELECT no FROM club_docs WHERE no = $1 FOR UPDATE', [docNo]);
    if (!d) throw new AppError(404, '查無此序號');
    const { rows: [n] } = await c.query(`SELECT count(*)::int AS cnt, COALESCE(max(split_part(no, '-', 2)::int), 0) AS mx FROM club_atts WHERE doc_no = $1`, [docNo]);
    if (Number(n.cnt) >= MAX_FILES) throw new AppError(400, `每篇最多 ${MAX_FILES} 個附件`);
    const no = `${docNo}-${Number(n.mx) + 1}`;
    await c.query('INSERT INTO club_atts (no, doc_no, name, mime, size, data) VALUES ($1, $2, $3, $4, $5, $6)', [no, docNo, name, mime, buf.length, buf]);
    return { no, name, size: buf.length };
  });
}
async function getFile(no) {
  const [r] = await q('SELECT no, name, mime, size, data, path FROM club_atts WHERE no = $1', [no]);
  if (!r) throw new AppError(404, '查無此附件');
  if (r.data === null || r.data === undefined) throw new AppError(404, `此附件是舊版的路徑紀錄（${r.path || ''}），沒有檔案內容`);
  const data = Buffer.isBuffer(r.data) ? r.data : Buffer.from(String(r.data).replace(/^\\x/, ''), 'hex');
  return { ...r, data };
}

async function remove(no) {
  const r = await q('DELETE FROM club_docs WHERE no = $1 RETURNING no', [no]);
  if (!r.length) throw new AppError(404, '查無此序號');
  return { ok: true };
}
module.exports = { AppError, getPool, ensure, list, save, remove, addFile, getFile, taipeiToday, MAX_FILE, MAX_FILES };
