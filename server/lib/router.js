// Minimal JSON router on node:http. Handlers: async (req) => JSON-able value | Response.
//   req.method, req.path, req.query (Object of strings), req.params (from "/api/x/:id"), await req.json(),
//   req.state (AppState), req.raw (http.IncomingMessage).
// Throw HttpError(status, message) for client errors; DataError (or any Error with .status) maps to its status.

export class HttpError extends Error {
  constructor(status, message, details) {
    super(message);
    this.status = status;
    this.details = details;
  }
}

/** A user-facing data problem (bad id, missing game data, unreadable save): HTTP 400. */
export class DataError extends Error {
  constructor(message) {
    super(message);
    this.status = 400;
  }
}

/** A non-JSON response (files, icons). */
export class Response {
  constructor(body, { status = 200, type = 'application/octet-stream', headers = {} } = {}) {
    this.body = body;
    this.status = status;
    this.type = type;
    this.headers = headers;
  }
}

export class Router {
  constructor() { this.routes = []; }

  add(method, pattern, handler) {
    const keys = [];
    const re = new RegExp('^' + pattern.replace(/\/:([A-Za-z_]+)/g, (_, k) => { keys.push(k); return '/([^/]+)'; }) + '/?$');
    this.routes.push({ method: method.toUpperCase(), re, keys, handler, pattern });
    return this;
  }
  get(p, h) { return this.add('GET', p, h); }
  post(p, h) { return this.add('POST', p, h); }
  put(p, h) { return this.add('PUT', p, h); }
  delete(p, h) { return this.add('DELETE', p, h); }

  /** @returns {{handler, params} | {status: 404|405}} */
  match(method, path) {
    let pathMatched = false;
    for (const r of this.routes) {
      const m = r.re.exec(path);
      if (!m) continue;
      pathMatched = true;
      if (r.method !== method) continue;
      const params = {};
      r.keys.forEach((k, i) => { params[k] = decodeURIComponent(m[i + 1]); });
      return { handler: r.handler, params };
    }
    return { status: pathMatched ? 405 : 404 };
  }

  list() { return this.routes.map((r) => `${r.method} ${r.pattern}`); }
}
