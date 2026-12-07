import { readFileSync, statSync } from 'node:fs';
import {
  createServer as createHttpServer,
  type IncomingMessage,
  type Server,
  type ServerResponse,
} from 'node:http';
import { extname, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseExclude, pickName } from './assign.js';
import { type Catalog, loadCatalog } from './catalog.js';
import type { NameEntry, NameResponse } from './types.js';

const SERVICE_ROOT = fileURLToPath(new URL('..', import.meta.url));

function packageVersion(): string {
  try {
    const parsed = JSON.parse(
      readFileSync(fileURLToPath(new URL('../package.json', import.meta.url)), 'utf8'),
    ) as { version?: unknown };
    return typeof parsed.version === 'string' ? parsed.version : '0.0.0';
  } catch {
    return '0.0.0';
  }
}

const VERSION = packageVersion();

const CORS: Record<string, string> = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, HEAD, POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type',
  'Access-Control-Max-Age': '86400',
};

const SECURITY: Record<string, string> = {
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
};

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
};

class HttpError extends Error {
  readonly status: number;

  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

function headerValue(req: IncomingMessage, name: string): string | undefined {
  const value = req.headers[name];
  if (Array.isArray(value)) return value[0];
  return value;
}

/**
 * The origin image URLs are built against.
 *
 * A reverse proxy may terminate TLS and forward the original scheme and host,
 * so those win over the connection's own view. `PUBLIC_ORIGIN` is the explicit
 * override for a deployment where neither header is trustworthy.
 */
function publicOrigin(req: IncomingMessage): string {
  const configured = process.env.PUBLIC_ORIGIN?.trim();
  if (configured) return configured.replace(/\/+$/, '');

  const proto =
    headerValue(req, 'x-forwarded-proto')?.split(',')[0]?.trim() ??
    (headerValue(req, 'x-forwarded-ssl') === 'on' ? 'https' : 'http');
  const host =
    headerValue(req, 'x-forwarded-host')?.split(',')[0]?.trim() ?? req.headers.host ?? 'localhost';
  return `${proto}://${host}`;
}

function withImageUrl(entry: NameEntry, origin: string): NameResponse {
  return { ...entry, image_url: `${origin}${entry.image}` };
}

function sendJson(
  res: ServerResponse,
  status: number,
  body: unknown,
  headOnly: boolean,
  cacheControl = 'no-store',
): void {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    ...CORS,
    ...SECURITY,
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(payload),
    'Cache-Control': cacheControl,
  });
  if (headOnly) res.end();
  else res.end(payload);
}

function sendError(res: ServerResponse, status: number, message: string, headOnly: boolean): void {
  sendJson(res, status, { error: message }, headOnly);
}

async function readJson(req: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    size += buffer.length;
    if (size > 64 * 1024) throw new HttpError(413, 'request body is too large');
    chunks.push(buffer);
  }
  if (size === 0) return {};
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8')) as unknown;
  } catch {
    throw new HttpError(400, 'request body is not valid JSON');
  }
}

function serveFile(
  res: ServerResponse,
  headOnly: boolean,
  root: string,
  relative: string,
  cacheControl: string,
): void {
  if (relative.includes('\0')) throw new HttpError(400, 'invalid path');
  const file = resolve(root, relative);
  if (file !== root && !file.startsWith(root + sep)) {
    throw new HttpError(404, 'not found');
  }
  let stat: ReturnType<typeof statSync>;
  try {
    stat = statSync(file);
  } catch {
    throw new HttpError(404, 'not found');
  }
  if (!stat.isFile()) throw new HttpError(404, 'not found');

  res.writeHead(200, {
    ...CORS,
    ...SECURITY,
    'Content-Type': MIME[extname(file).toLowerCase()] ?? 'application/octet-stream',
    'Content-Length': stat.size,
    'Cache-Control': cacheControl,
  });
  if (headOnly) {
    res.end();
    return;
  }
  res.end(readFileSync(file));
}

function queryExclude(url: URL): string[] {
  return url.searchParams.getAll('exclude').flatMap((value) => parseExclude(value));
}

function bodyExclude(body: unknown): string[] {
  if (typeof body !== 'object' || body === null || Array.isArray(body)) return [];
  return parseExclude((body as Record<string, unknown>).exclude);
}

function bodyCurrent(body: unknown): string | null {
  if (typeof body !== 'object' || body === null || Array.isArray(body)) return null;
  const value = (body as Record<string, unknown>).current;
  return typeof value === 'string' && value.trim() !== '' ? value : null;
}

export interface AppOptions {
  catalog?: Catalog;
  /** Repository root holding `public/` and `images/`. */
  root?: string;
}

/** Builds the HTTP server without binding a port, so tests can use `listen(0)`. */
export function createApp(options: AppOptions = {}): Server {
  const catalog = options.catalog ?? loadCatalog();
  const root = resolve(options.root ?? SERVICE_ROOT);
  const publicRoot = resolve(root, 'public');
  const imagesRoot = resolve(root, 'images');

  return createHttpServer(async (req, res) => {
    const method = req.method ?? 'GET';
    const headOnly = method === 'HEAD';

    if (method === 'OPTIONS') {
      res.writeHead(204, { ...CORS, ...SECURITY });
      res.end();
      return;
    }

    try {
      const url = new URL(req.url ?? '/', 'http://localhost');
      let pathname: string;
      try {
        pathname = decodeURIComponent(url.pathname);
      } catch {
        throw new HttpError(400, 'invalid path');
      }

      if (method === 'GET' || method === 'HEAD') {
        if (pathname === '/health') {
          const journal = catalog.names.filter((entry) => entry.imageKind === 'journal').length;
          const art = catalog.names.filter((entry) => entry.imageKind === 'art').length;
          sendJson(
            res,
            200,
            {
              status: 'ok',
              service: 'deepthought',
              version: VERSION,
              names: catalog.names.length,
              journal,
              art,
              avatars: catalog.names.length - journal - art,
              catalogVersion: catalog.version,
              generatedAt: catalog.generatedAt,
            },
            headOnly,
            'no-store',
          );
          return;
        }

        if (pathname === '/v1/names') {
          const origin = publicOrigin(req);
          sendJson(
            res,
            200,
            {
              version: catalog.version,
              generatedAt: catalog.generatedAt,
              count: catalog.names.length,
              names: catalog.names.map((entry) => withImageUrl(entry, origin)),
            },
            headOnly,
            'public, max-age=30, stale-while-revalidate=300',
          );
          return;
        }

        if (pathname === '/v1/names/random') {
          const origin = publicOrigin(req);
          const current = url.searchParams.get('current');
          const entry = pickName(
            catalog.names,
            queryExclude(url),
            current !== null && current.trim() !== '' ? current : null,
          );
          sendJson(res, 200, withImageUrl(entry, origin), headOnly);
          return;
        }

        if (pathname.startsWith('/v1/names/')) {
          const slug = pathname.slice('/v1/names/'.length).replace(/\/+$/, '');
          const entry = catalog.bySlug.get(slug);
          if (!entry) throw new HttpError(404, `no name with slug ${JSON.stringify(slug)}`);
          sendJson(res, 200, withImageUrl(entry, publicOrigin(req)), headOnly);
          return;
        }

        if (pathname === '/' || pathname === '/index.html') {
          serveFile(res, headOnly, publicRoot, 'index.html', 'no-cache');
          return;
        }
        if (pathname === '/app.js') {
          serveFile(res, headOnly, publicRoot, 'app.js', 'no-cache');
          return;
        }
        if (pathname === '/styles.css') {
          serveFile(res, headOnly, publicRoot, 'styles.css', 'no-cache');
          return;
        }
        if (pathname.startsWith('/images/')) {
          serveFile(
            res,
            headOnly,
            imagesRoot,
            pathname.slice('/images/'.length),
            'public, max-age=2592000, immutable',
          );
          return;
        }
      }

      if (method === 'POST' && pathname === '/v1/names/assign') {
        const body = await readJson(req);
        const entry = pickName(catalog.names, bodyExclude(body), bodyCurrent(body));
        sendJson(res, 200, withImageUrl(entry, publicOrigin(req)), headOnly);
        return;
      }

      if (pathname.startsWith('/v1/')) {
        throw new HttpError(404, 'not found');
      }
      throw new HttpError(404, 'not found');
    } catch (error) {
      if (error instanceof HttpError) {
        sendError(res, error.status, error.message, headOnly);
        return;
      }
      console.error('deepthought: request failed', error);
      sendError(res, 500, 'internal error', headOnly);
    }
  });
}

/** Starts the service on `PORT` (default 8787) and `HOST` (default 0.0.0.0). */
export function start(): Server {
  const port = Number(process.env.PORT ?? 8787);
  const host = process.env.HOST ?? '0.0.0.0';
  const catalog = loadCatalog();
  const server = createApp({ catalog });

  server.listen(port, host, () => {
    console.log(
      `deepThough ${VERSION} listening on http://${host}:${port} ` +
        `(${catalog.names.length} names, catalog ${catalog.generatedAt})`,
    );
  });

  const shutdown = (signal: string): void => {
    console.log(`deepThough: ${signal}, closing`);
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(1), 5000).unref();
  };
  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));
  return server;
}

const entry = process.argv[1];
if (entry !== undefined && resolve(entry) === fileURLToPath(import.meta.url)) {
  start();
}
