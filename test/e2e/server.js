// Static server for the scenario fixtures on 127.0.0.1. The browser maps every
// *.test host to 127.0.0.1, so url('shop.test', '/truyo.html') is a real site.
// Dynamic answers come from the routes under /_/ (GET unless marked):
//   /_/redirect?to=<url>&status=302|303|307   redirects (302 by default)
//   /_/cookie?set=<name>=<value>[&set=...][&httponly=1][&to=<url>]   sets each cookie (path /,
//     a year; HttpOnly with httponly=1), then redirects to `to`, or answers a small page
//   /_/needs?cookie=<name>&ok=<url>&fail=<url>   redirects to ok when the request carries the
//     cookie, else to fail
//   /_/loop?other=<host>&cookie=<name>   while the request lacks the cookie, 302s to the same
//     path on `other` (same port), naming this host as its `other`: two hosts that lack it
//     redirect to each other until the browser gives up; a "Signed in" page when it carries it
//   POST /_/post?to=<url>&status=302|303   ignores the body and redirects (303 by default)
//   /_/status?code=<n>   that status, no body
// No answer of theirs is cached.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const FIXTURES = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fixtures');
const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json',
  '.svg': 'image/svg+xml',
  '.xml': 'application/xml',
  '.png': 'image/png',
  '.txt': 'text/plain; charset=utf-8',
};

const YEAR_S = 60 * 60 * 24 * 365;
const NO_STORE = { 'cache-control': 'no-store' };

// Whether the request carries a cookie of that name.
const carries = (req, name) => (req.headers.cookie || '').split(/;\s*/).some((pair) => pair.split('=')[0] === name);

// A redirect to `to` with status (one of allowed, else the first of them); 400 without `to`.
function redirect(res, to, status, allowed, headers = {}) {
  if (!to) {
    res.writeHead(400, NO_STORE).end();
    return;
  }
  res.writeHead(allowed.includes(status) ? status : allowed[0], { ...NO_STORE, ...headers, location: to }).end();
}

function route(req, res, url) {
  const q = url.searchParams;
  const status = Number(q.get('status'));
  if (url.pathname === '/_/post') {
    if (req.method !== 'POST') {
      res.writeHead(405, NO_STORE).end();
      return;
    }
    req.resume();
    req.on('end', () => redirect(res, q.get('to'), status, [303, 302]));
    return;
  }
  if (req.method !== 'GET') {
    res.writeHead(405, NO_STORE).end();
    return;
  }
  switch (url.pathname) {
    case '/_/redirect':
      redirect(res, q.get('to'), status, [302, 303, 307]);
      return;
    case '/_/cookie': {
      const cookies = q.getAll('set').map((pair) => `${pair}; Path=/; Max-Age=${YEAR_S}${q.get('httponly') === '1' ? '; HttpOnly' : ''}`);
      if (q.get('to')) {
        redirect(res, q.get('to'), 302, [302], { 'set-cookie': cookies });
        return;
      }
      res.writeHead(200, { ...NO_STORE, 'content-type': 'text/html; charset=utf-8', 'set-cookie': cookies });
      res.end('<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><title>Cookie set</title></head><body><p>Cookie set.</p></body></html>');
      return;
    }
    case '/_/needs':
      redirect(res, q.get(carries(req, q.get('cookie')) ? 'ok' : 'fail'), 302, [302]);
      return;
    case '/_/loop': {
      const name = q.get('cookie');
      const other = q.get('other');
      if (!name || !other) {
        res.writeHead(400, NO_STORE).end();
        return;
      }
      if (carries(req, name)) {
        res.writeHead(200, { ...NO_STORE, 'content-type': 'text/html; charset=utf-8' });
        res.end('<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><title>Signed in</title></head><body><h1 id="signed-in">Signed in</h1></body></html>');
        return;
      }
      const here = String(req.headers.host || '').replace(/:\d+$/, '');
      const next = `/_/loop?other=${encodeURIComponent(here)}&cookie=${encodeURIComponent(name)}`;
      redirect(res, `http://${other}:${req.socket.localPort}${next}`, 302, [302]);
      return;
    }
    case '/_/status': {
      const code = Number(q.get('code'));
      res.writeHead(Number.isInteger(code) && code >= 200 && code <= 599 ? code : 400, NO_STORE).end();
      return;
    }
    default:
      res.writeHead(404, NO_STORE).end();
  }
}

function serve(req, res) {
  let url;
  let file;
  try {
    url = new URL(req.url, 'http://fixtures');
    if (url.pathname.startsWith('/_/')) {
      route(req, res, url);
      return;
    }
    file = path.join(FIXTURES, decodeURIComponent(url.pathname));
  } catch {
    res.writeHead(400).end();
    return;
  }
  if (!file.startsWith(FIXTURES + path.sep)) {
    res.writeHead(403).end();
    return;
  }
  fs.readFile(file, (err, body) => {
    if (err) {
      res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' }).end('not found');
      return;
    }
    res.writeHead(200, { 'content-type': TYPES[path.extname(file).toLowerCase()] || 'application/octet-stream' });
    res.end(body);
  });
}

export function startServer() {
  const server = http.createServer(serve);
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      resolve({
        port,
        url: (host, urlPath) => `http://${host}:${port}${urlPath}`,
        close: () => new Promise((done) => {
          server.closeAllConnections();
          server.close(() => done());
        }),
      });
    });
  });
}
