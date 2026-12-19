/**
 * 本機開發伺服器（Vercel 上不會用到）：npm run dev → http://localhost:3000
 */
require('./src/env');
const http = require('http');
const fs = require('fs');
const path = require('path');
const { run } = require('./src/handlers');

const PORT = Number(process.env.PORT) || 3000;
const PUBLIC = path.join(__dirname, 'public');
const readBody = (req) => new Promise((resolve) => {
  let d = '';
  req.on('data', (c) => { d += c; if (d.length > 5000000) req.destroy(); });
  req.on('end', () => { try { resolve(d ? JSON.parse(d) : {}); } catch (_) { resolve({}); } });
});
http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  const m = url.pathname.match(/^\/api\/([a-z]+)$/);
  if (m) {
    const r = await run(m[1], { method: req.method, query: Object.fromEntries(url.searchParams), body: ['POST', 'PUT'].includes(req.method) ? await readBody(req) : {}, headers: req.headers });
    if (r.raw) { res.writeHead(r.status, r.headers); return res.end(r.raw); }
    res.writeHead(r.status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...(r.headers || {}) });
    return res.end(JSON.stringify(r.data));
  }
  const file = path.join(PUBLIC, url.pathname === '/' ? 'index.html' : decodeURIComponent(url.pathname));
  if (!file.startsWith(PUBLIC) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) { res.writeHead(404); return res.end('Not found'); }
  res.writeHead(200, { 'Content-Type': file.endsWith('.html') ? 'text/html; charset=utf-8' : 'application/octet-stream' });
  fs.createReadStream(file).pipe(res);
}).listen(PORT, () => console.log(`http://localhost:${PORT}  (老IT人俱樂部 知識庫)`));
