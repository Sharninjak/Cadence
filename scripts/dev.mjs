import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';

const root = new URL('../', import.meta.url);
const allow = new Set([
  'index.html', 'assets/theme.css', 'assets/stagnation.css', 'assets/reconcile.js',
  'assets/store.js', 'assets/sync.js', 'assets/domain.js', 'assets/life.js',
  'assets/attachments.js', 'assets/calendar.js', 'assets/ui.js', 'assets/daily.js',
  'assets/dashboard.js', 'assets/app.js', 'assets/pwa.js', 'assets/misc-annotations.js',
  'assets/misc-annotations-ui.js', 'manifest.json', 'sw.js', 'icon.svg', 'dist/local.html',
]);
const mime = { html: 'text/html; charset=utf-8', js: 'text/javascript; charset=utf-8', css: 'text/css; charset=utf-8', json: 'application/json', svg: 'image/svg+xml' };

createServer(async (req, res) => {
  const path = new URL(req.url, 'http://localhost').pathname.slice(1) || 'index.html';
  if (!allow.has(path)) { res.writeHead(404); res.end(); return; }
  try {
    const data = await readFile(new URL(path, root));
    res.writeHead(200, { 'Content-Type': mime[path.split('.').pop()], 'Cache-Control': 'no-store' });
    res.end(data);
  } catch { res.writeHead(404); res.end(); }
}).listen(8138, '127.0.0.1', () => console.log('Cadence development: http://127.0.0.1:8138/'));
