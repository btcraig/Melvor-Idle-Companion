// HTTP server: JSON API under /api, item icons under /icons, the built frontend (web/dist) for everything else.
//   node server/index.js [--port 8770] [--open]
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { exec } from 'node:child_process';
import { Router, HttpError, Response } from './lib/router.js';
import { AppState } from './state.js';
import { ICONS_DIR, WEB_DIST } from './paths.js';
import registerCore from './api/core.js';
import registerTracking from './api/tracking.js';
import registerSim from './api/sim.js';

const MAX_BODY = 64 << 20;   // save uploads are a few MB
const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.webp': 'image/webp',
  '.jpg': 'image/jpeg', '.ico': 'image/x-icon', '.woff2': 'font/woff2', '.map': 'application/json',
};

export function buildRouter() {
  const router = new Router();
  registerCore(router);
  registerTracking(router);
  registerSim(router);
  return router;
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (c) => {
      size += c.length;
      if (size > MAX_BODY) { reject(new HttpError(413, 'request body too large')); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

function send(res, status, body, type, headers = {}) {
  res.writeHead(status, { 'Content-Type': type, 'Cache-Control': 'no-store', ...headers });
  res.end(body);
}

/** Serve a file from `root` without letting the path escape it. Returns false if not found. */
function serveFile(res, root, rel, cache = 'no-cache') {
  const file = path.resolve(root, '.' + path.posix.normalize('/' + rel));
  if (!file.startsWith(path.resolve(root) + path.sep)) return false;
  let st;
  try { st = fs.statSync(file); } catch { return false; }
  if (!st.isFile()) return false;
  res.writeHead(200, { 'Content-Type': MIME[path.extname(file).toLowerCase()] || 'application/octet-stream',
    'Content-Length': st.size, 'Cache-Control': cache });
  fs.createReadStream(file).pipe(res);
  return true;
}

export function createServer(state = new AppState(), router = buildRouter()) {
  return http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://localhost');
    const p = decodeURIComponent(url.pathname);
    try {
      if (p.startsWith('/api/')) {
        const m = router.match(req.method, p);
        if (!m.handler) throw new HttpError(m.status, m.status === 404 ? `no route ${p}` : `${req.method} not allowed on ${p}`);
        let bodyBuf = null;
        const request = {
          method: req.method, path: p, params: m.params, state, raw: req,
          query: Object.fromEntries(url.searchParams),
          async buffer() { bodyBuf ??= await readBody(req); return bodyBuf; },
          async json() {
            const b = await this.buffer();
            if (!b.length) return {};
            try { return JSON.parse(b.toString('utf8')); } catch { throw new HttpError(400, 'body is not valid JSON'); }
          },
        };
        const out = await m.handler(request);
        if (out instanceof Response) return send(res, out.status, out.body, out.type, out.headers);
        return send(res, 200, JSON.stringify(out ?? null), 'application/json');
      }
      if (req.method !== 'GET' && req.method !== 'HEAD') throw new HttpError(405, 'method not allowed');
      if (p.startsWith('/icons/')) {
        if (serveFile(res, ICONS_DIR, p.slice('/icons/'.length), 'public, max-age=86400')) return;
        throw new HttpError(404, 'no such icon');
      }
      if (serveFile(res, WEB_DIST, p === '/' ? 'index.html' : p.slice(1))) return;
      // SPA fallback: client-side routes get index.html
      if (!path.extname(p) && serveFile(res, WEB_DIST, 'index.html')) return;
      if (!fs.existsSync(WEB_DIST)) {
        return send(res, 503, 'Frontend not built. Run: npm run build (or npm run dev for development).', 'text/plain');
      }
      throw new HttpError(404, 'not found');
    } catch (e) {
      const status = e.status && e.status >= 400 && e.status < 600 ? e.status : 500;
      if (status === 500) console.error(e);
      if (!res.headersSent) {
        send(res, status, JSON.stringify({ error: e.message || String(e), ...(e.details ? { details: e.details } : {}) }),
          'application/json');
      } else res.end();
    }
  });
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(new URL(import.meta.url).pathname.replace(/^\/(\w:)/, '$1'));
if (isMain) {
  const args = process.argv.slice(2);
  const port = Number(args[args.indexOf('--port') + 1] || process.env.PORT || 8770) || 8770;
  const server = createServer();
  server.listen(port, '127.0.0.1', () => {
    const url = `http://127.0.0.1:${port}/`;
    console.log(`Melvor Idle 2 Companion on ${url}`);
    if (args.includes('--open')) exec(process.platform === 'win32' ? `start "" "${url}"` : `xdg-open ${url}`);
  });
}
