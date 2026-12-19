/**
 * API（Vercel Functions 與本機 server.js 共用）
 * GET  /api/login                       是否已登入 {authed}
 * POST /api/login {password}            群組密碼登入，發 30 天 Cookie
 * POST /api/login {action:'logout'}      登出（清除 Cookie）
 * GET  /api/docs?s=&e=&c=               查詢（日期 YYYY.MM.DD）
 * POST /api/docs {subject,body,createdBy,cat,paths[]}   新增
 * PUT  /api/docs?no=26001 {...}          修改
 * DELETE /api/docs?no=26001              刪除（附件一併刪除）
 * GET  /api/files?no=26001-1[&dl=1]     開啟／下載附件
 * POST /api/files?doc=26001 {name,mime,data}  上傳附件（Base64，每檔 3 MB 內、每篇 10 個）
 * 環境變數：DATABASE_URL、CLUB_PASSWORD（群組密碼，至少 6 碼）、SESSION_SECRET（Cookie 簽章，自訂亂碼）
 */
const crypto = require('crypto');
const db = require('./db');
const { AppError } = db;

const COOKIE = 'club_t';
const DAYS = 30;
function secret() {
  if (process.env.SESSION_SECRET) return process.env.SESSION_SECRET;
  if (process.env.VERCEL) throw new AppError(503, '伺服器未設定 SESSION_SECRET');
  return 'dev-only-secret';
}
const mac = (s) => crypto.createHmac('sha256', secret()).update(`club:${s}`).digest('base64url');
const sign = (exp) => `${exp}.${mac(exp)}`;
function valid(tok) {
  const [exp, sig] = String(tok || '').split('.');
  if (!exp || !sig || !(Number(exp) > Date.now() / 1000)) return false;
  const a = Buffer.from(sig), b = Buffer.from(mac(exp));
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}
function authed(headers) {
  for (const part of String(headers.cookie || '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0 && part.slice(0, i).trim() === COOKIE && valid(part.slice(i + 1).trim())) return true;
  }
  return false;
}
const isHttps = (h) => String(h['x-forwarded-proto'] || '').includes('https') || Boolean(process.env.VERCEL);
function samePassword(input) {
  const pw = process.env.CLUB_PASSWORD || '';
  if (pw.length < 6) throw new AppError(503, '伺服器未設定群組密碼 CLUB_PASSWORD（至少 6 碼）');
  const a = crypto.createHash('sha256').update(String(input)).digest(), b = crypto.createHash('sha256').update(pw).digest();
  return crypto.timingSafeEqual(a, b);
}
const ok = (data, headers) => ({ status: 200, data, headers });

// 可以直接在瀏覽器開啟的檔案類型（其他一律下載，避免上傳的網頁檔在本站執行）
const INLINE = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', pdf: 'application/pdf',
  txt: 'text/plain; charset=utf-8', csv: 'text/plain; charset=utf-8', md: 'text/plain; charset=utf-8', mp3: 'audio/mpeg', mp4: 'video/mp4', m4a: 'audio/mp4' };
function fileResponse(f, download) {
  const ext = (String(f.name).match(/\.([A-Za-z0-9]+)$/) || [])[1];
  const type = INLINE[String(ext || '').toLowerCase()];
  const inline = Boolean(type) && !download;
  const ascii = String(f.name).replace(/[^\x20-\x7e]/g, '_').replace(/["\\]/g, '_');
  const headers = {
    'Content-Type': inline ? type : 'application/octet-stream',
    'Content-Disposition': `${inline ? 'inline' : 'attachment'}; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(f.name)}`,
    'Content-Length': String(f.data.length),
    'X-Content-Type-Options': 'nosniff',
    'Cache-Control': 'private, no-store',
  };
  if (type !== 'application/pdf') headers['Content-Security-Policy'] = "default-src 'none'; img-src 'self'; media-src 'self'; style-src 'unsafe-inline'; sandbox";
  return { status: 200, raw: f.data, headers };
}

const handlers = {
  async login({ method, body, headers }) {
    if (method === 'GET') return ok({ authed: authed(headers) }); // 進首頁時確認是否已登入
    if (method !== 'POST') throw new AppError(405, '不支援');
    if (body.action === 'logout') return ok({ ok: true }, { 'Set-Cookie': `${COOKIE}=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0${isHttps(headers) ? '; Secure' : ''}` });
    if (!samePassword(body.password || '')) { await new Promise((r) => setTimeout(r, 1500)); throw new AppError(401, '密碼錯誤'); }
    const exp = Math.floor(Date.now() / 1000) + DAYS * 86400;
    return ok({ ok: true }, { 'Set-Cookie': `${COOKIE}=${sign(exp)}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${DAYS * 86400}${isHttps(headers) ? '; Secure' : ''}` });
  },
  async docs({ method, query, body, headers }) {
    if (!authed(headers)) throw new AppError(401, '請先登入');
    const no = String(query.no || '').trim();
    if (no && !/^\d{2}\d{3,6}$/.test(no)) throw new AppError(400, '序號格式錯誤');
    if (method === 'GET') return ok(await db.list(query));
    if (method === 'POST') return ok(await db.save(body, null));
    if (method === 'PUT') { if (!no) throw new AppError(400, '缺少序號'); return ok(await db.save(body, no)); }
    if (method === 'DELETE') { if (!no) throw new AppError(400, '缺少序號'); return ok(await db.remove(no)); }
    throw new AppError(405, '不支援');
  },
  /** 附件：GET ?no=26001-1[&dl=1] 開啟／下載；POST ?doc=26001 {name,mime,data(base64)} 上傳 */
  async files({ method, query, body, headers }) {
    if (!authed(headers)) throw new AppError(401, '請先登入');
    if (method === 'GET') {
      const no = String(query.no || '');
      if (!/^\d{5,8}-\d{1,3}$/.test(no)) throw new AppError(400, '附件編號錯誤');
      return fileResponse(await db.getFile(no), query.dl === '1');
    }
    if (method === 'POST') {
      const doc = String(query.doc || '');
      if (!/^\d{5,8}$/.test(doc)) throw new AppError(400, '序號格式錯誤');
      return ok(await db.addFile(doc, body));
    }
    throw new AppError(405, '不支援');
  },
};

async function run(name, req) {
  try {
    const h = handlers[name];
    if (!h) throw new AppError(404, 'not found');
    return await h({ method: req.method, query: req.query || {}, body: req.body || {}, headers: req.headers || {} });
  } catch (e) {
    if (e.status) return { status: e.status, data: { error: e.message } };
    console.error(e);
    return { status: 500, data: { error: e.code ? `資料庫錯誤：${e.message}` : (e.message || '系統錯誤') } };
  }
}
function vercel(name) {
  return async (req, res) => {
    let body = req.body;
    if (typeof body === 'string') { try { body = JSON.parse(body); } catch (_) { body = {}; } }
    if (Buffer.isBuffer(body)) { try { body = JSON.parse(body.toString()); } catch (_) { body = {}; } }
    const r = await run(name, { method: req.method, query: req.query || {}, body, headers: req.headers || {} });
    if (!r.raw) res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    for (const [k, v] of Object.entries(r.headers || {})) res.setHeader(k, v);
    if (r.raw) { res.status(r.status); return res.end(r.raw); }
    res.status(r.status).json(r.data);
  };
}
module.exports = { run, vercel, handlers };
