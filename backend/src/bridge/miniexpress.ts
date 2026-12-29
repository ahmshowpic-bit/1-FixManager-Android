/**
 * Mini-Express: the small Express surface the backend actually uses, implemented in-process.
 * On Android there is no HTTP server; the WebView calls the dispatcher directly. Routers, guards,
 * validate(), ok(), AppError and the central error handler keep working UNCHANGED because they only
 * ever touch this subset: Router/use/get/post/put/patch/delete, req.{method,path,baseUrl,originalUrl,
 * params,query,body,header}, res.{locals,statusCode,status,json,setHeader,headersSent,once('finish'),end}.
 *
 * Only what the backend uses is implemented. Anything else throws loudly instead of failing silently.
 */

export type MiniNext = (err?: unknown) => void;
export type MiniHandler = (req: MiniRequest, res: MiniResponse, next: MiniNext) => void;
export type MiniErrorHandler = (err: unknown, req: MiniRequest, res: MiniResponse, next: MiniNext) => void;

export interface MiniRequest {
  method: string;
  /** Path within the current router mount (Express semantics). */
  path: string;
  baseUrl: string;
  originalUrl: string;
  params: Record<string, string>;
  query: Record<string, string>;
  body: unknown;
  header(name: string): string | undefined;
}

export interface MiniResponse {
  locals: Record<string, unknown>;
  statusCode: number;
  headersSent: boolean;
  status(n: number): MiniResponse;
  json(body: unknown): void;
  setHeader(k: string, v: string): void;
  getHeader(k: string): string | undefined;
  once(event: 'finish', fn: () => void): void;
  end(body?: unknown): void;
}

interface Layer {
  /** mount path for use() layers, null = matches everything */
  prefix: string | null;
  /** route method for route layers, null = use-layer */
  method: string | null;
  pattern: RegExp | null;
  paramNames: string[];
  handler: MiniHandler | MiniErrorHandler | MiniRouter;
}

const escapeRe = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

function compile(pathPattern: string, exact: boolean): { re: RegExp; names: string[] } {
  const names: string[] = [];
  const src = pathPattern
    .split('/')
    .map((seg) => {
      if (seg.startsWith(':')) { names.push(seg.slice(1)); return '([^/]+)'; }
      return escapeRe(seg);
    })
    .join('/');
  return { re: new RegExp(`^${src}${exact ? '/?$' : '(?=/|$)'}`), names };
}

export class MiniRouter {
  readonly stack: Layer[] = [];

  use(...args: unknown[]): this {
    let prefix: string | null = null;
    let fns = args;
    if (typeof args[0] === 'string') { prefix = args[0]; fns = args.slice(1); }
    for (const fn of fns) {
      this.stack.push({ prefix, method: null, pattern: prefix ? compile(prefix, false).re : null, paramNames: [], handler: fn as MiniHandler });
    }
    return this;
  }

  private routeOne(method: string, path: string, handlers: unknown[]): this {
    const { re, names } = compile(path, true);
    // a route is modeled as one use-style layer per handler sharing the same exact-match gate
    for (const h of handlers) this.stack.push({ prefix: null, method, pattern: re, paramNames: names, handler: h as MiniHandler });
    return this;
  }
  get(path: string, ...h: unknown[]): this { return this.routeOne('GET', path, h); }
  post(path: string, ...h: unknown[]): this { return this.routeOne('POST', path, h); }
  put(path: string, ...h: unknown[]): this { return this.routeOne('PUT', path, h); }
  patch(path: string, ...h: unknown[]): this { return this.routeOne('PATCH', path, h); }
  delete(path: string, ...h: unknown[]): this { return this.routeOne('DELETE', path, h); }
}

/** One dispatch: walks the stack, waits for next()/response, routes errors to 4-arg handlers. */
export async function dispatch(
  router: MiniRouter,
  method: string,
  rawPath: string,
  body: unknown,
  headers: Record<string, string>,
): Promise<{ status: number; body: unknown; headers: Record<string, string> }> {
  const qIdx = rawPath.indexOf('?');
  const pathOnly = (qIdx < 0 ? rawPath : rawPath.slice(0, qIdx)) || '/';
  const query: Record<string, string> = {};
  if (qIdx >= 0) for (const pair of rawPath.slice(qIdx + 1).split('&')) {
    if (!pair) continue;
    const eq = pair.indexOf('=');
    const k = decodeURIComponent(eq < 0 ? pair : pair.slice(0, eq));
    const v = eq < 0 ? '' : decodeURIComponent(pair.slice(eq + 1).replace(/\+/g, ' '));
    // A repeated `kinds[]=…` pair (how axios sends an array) keeps every value, comma-joined, so the
    // schema's fold sees them all instead of only the last one.
    if (k in query) { if (k.endsWith('[]')) query[k] = `${query[k]},${v}`; }
    else query[k] = v;
  }

  const outHeaders: Record<string, string> = {};
  const finishFns: Array<() => void> = [];
  let done: { status: number; body: unknown } | null = null;
  let finishResolve: () => void = () => {};
  const finished = new Promise<void>((res) => { finishResolve = res; });

  const res: MiniResponse = {
    locals: {},
    statusCode: 200,
    get headersSent() { return done !== null; },
    status(n: number) { this.statusCode = n; return this; },
    json(b: unknown) { if (!done) { done = { status: this.statusCode, body: b ?? null }; finishResolve(); } },
    setHeader(k: string, v: string) { outHeaders[k.toLowerCase()] = v; },
    getHeader(k: string) { return outHeaders[k.toLowerCase()]; },
    once(_e: 'finish', fn: () => void) { finishFns.push(fn); },
    end(b?: unknown) { if (!done) { done = { status: this.statusCode, body: b ?? null }; finishResolve(); } },
  };

  const req: MiniRequest = {
    method: method.toUpperCase(),
    path: pathOnly,
    baseUrl: '',
    originalUrl: rawPath,
    params: {},
    query,
    body,
    header(name: string) { return headers[name.toLowerCase()]; },
  };

  const isErrHandler = (h: unknown): boolean => typeof h === 'function' && (h as Function).length === 4;

  function runHandler(h: MiniHandler, base: string, p: string, params: Record<string, string>): Promise<void> {
    req.baseUrl = base; req.path = p; req.params = params;
    return new Promise((resolve, reject) => {
      const next: MiniNext = (e?: unknown) => { if (e) reject(e as Error); else resolve(); };
      try {
        const r: unknown = (h as (...a: unknown[]) => unknown)(req, res, next);
        if (r && typeof (r as Promise<unknown>).then === 'function') {
          // async handler: resolves when it returns, when it calls next, or when it responds
          void Promise.race([finished, r as Promise<unknown>]).then(() => resolve(), reject);
        } else {
          // sync handler: wait for next() OR the response, whichever comes first
          void finished.then(() => resolve());
        }
      } catch (e) { reject(e as Error); }
    });
  }

  function runErrHandler(h: MiniErrorHandler, e: unknown, base: string, p: string): Promise<void> {
    req.baseUrl = base; req.path = p;
    return new Promise((resolve, reject) => {
      const next: MiniNext = (ne?: unknown) => { if (ne) reject(ne as Error); else resolve(); };
      try {
        const r: unknown = h(e, req, res, next);
        if (r && typeof (r as Promise<unknown>).then === 'function') void Promise.race([finished, r as Promise<unknown>]).then(() => resolve(), reject);
        else void finished.then(() => resolve());
      } catch (ne) { reject(ne as Error); }
    });
  }

  async function walk(r: MiniRouter, base: string, p: string): Promise<void> {
    let err: unknown;
    for (const layer of r.stack) {
      if (done) return;
      const target = layer.handler;
      if (target instanceof MiniRouter) {
        if (err) continue;
        let mount = '';
        if (layer.prefix) {
          const m = layer.pattern!.exec(p);
          if (!m) continue;
          mount = m[0].replace(/\/$/, '');
        }
        try { await walk(target, base + mount, p.slice(mount.length) || '/'); }
        catch (e) { err = e; }
        continue;
      }
      if (isErrHandler(target)) {
        if (!err) continue;
        const thisErr = err; err = undefined;
        try { await runErrHandler(target as MiniErrorHandler, thisErr, base, p); }
        catch (e) { err = e; }
        continue;
      }
      if (err) continue;
      // plain handler or route layer
      let params: Record<string, string> = {};
      if (layer.method !== null) {
        if (layer.method !== req.method) continue;
        const m = layer.pattern!.exec(p);
        if (!m) continue;
        params = {};
        layer.paramNames.forEach((n, i) => { params[n] = decodeURIComponent(m[i + 1]!); });
      } else if (layer.prefix) {
        // use(fn) with a path prefix
        const m = layer.pattern!.exec(p);
        if (!m) continue;
        // handler sees the sub-path (Express semantics)
        try { await runHandler(target as MiniHandler, base + m[0].replace(/\/$/, ''), p.slice(m[0].length) || '/', {}); }
        catch (e) { err = e; }
        continue;
      }
      try { await runHandler(target as MiniHandler, base, p, params); }
      catch (e) { err = e; }
    }
    if (err) throw err;
  }

  try {
    await walk(router, '', pathOnly);
  } catch (e) {
    return { status: 500, body: { success: false, error: { code: 'INTERNAL_ERROR', message: 'حدث خطأ غير متوقع' } }, headers: outHeaders };
  }
  if (done) for (const fn of finishFns) { try { fn(); } catch { /* logging must not break the response */ } }
  const d = done as { status: number; body: unknown } | null;
  if (!d) return { status: 404, body: { success: false, error: { code: 'NOT_FOUND', message: `المسار غير موجود: ${req.method} ${pathOnly}` } }, headers: outHeaders };
  return { status: d.status, body: d.body, headers: outHeaders };
}
