#!/usr/bin/env node
// Tiny local server for testing (npm run dev). Serves public/ with the same 404 page and the
// same security headers (from public/_headers) that Cloudflare Pages uses. No dependencies.
import http from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import { extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../public/', import.meta.url));
const port = +(process.env.PORT || 8080);
const types = { '.html': 'text/html; charset=utf-8', '.css': 'text/css', '.js': 'text/javascript', '.json': 'application/json',
  '.webmanifest': 'application/manifest+json', '.svg': 'image/svg+xml', '.png': 'image/png', '.txt': 'text/plain', '.xml': 'application/xml' };

// headers that apply to every path ("/*" block in _headers), so the CSP is tested locally too
const global = {};
{ const lines = (await readFile(join(root, '_headers'), 'utf8')).split('\n'); let on = false;
  for (const l of lines) { if (/^\S/.test(l)) on = l.trim() === '/*'; else if (on && l.includes(':')) { const i = l.indexOf(':'); global[l.slice(0, i).trim()] = l.slice(i + 1).trim(); } } }

http.createServer(async (req, res) => {
  for (const [k, v] of Object.entries(global)) res.setHeader(k, v);
  let path = normalize(decodeURIComponent(new URL(req.url, 'http://x').pathname)).replace(/^(\.\.[/\\])+/, '');
  let file = join(root, path);
  if (!file.startsWith(root)) { res.writeHead(403); return res.end(); }
  try { if ((await stat(file)).isDirectory()) file = join(file, 'index.html'); await stat(file); }
  catch { res.writeHead(404, { 'Content-Type': types['.html'] }); return res.end(await readFile(join(root, '404.html'))); }
  res.writeHead(200, { 'Content-Type': types[extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-cache' });
  res.end(await readFile(file));
}).listen(port, () => console.log(`Evil Frank TV on http://localhost:${port}`));
