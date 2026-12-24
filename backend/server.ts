import dotenv from 'dotenv';
import express, {type Express} from 'express';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {createApiMiddleware} from './api.js';
import {getDatabaseTlsMode, parseAllowedDatabaseHosts} from './database.js';
import {isOriginAllowed, loadAuthConfig, parseAllowedOrigins} from './security.js';
import {initializeJobStore} from '../migrationJobStore.js';

const CONTENT_SECURITY_POLICY = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data:",
  "font-src 'self' data:",
  "connect-src 'self'",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "frame-ancestors 'none'",
].join('; ');

export function createBackendApp(): Express {
  const origins = parseAllowedOrigins(process.env.CORS_ORIGINS);
  const app = express();
  app.disable('x-powered-by');

  app.use((req, res, next) => {
    res.setHeader('Content-Security-Policy', CONTENT_SECURITY_POLICY);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
    res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
    if (req.secure) res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
    next();
  });

  app.use((req, res, next) => {
    const origin = req.headers.origin;
    if (origin && !isOriginAllowed(req.headers, origins)) {
      res.status(403).json({ok: false, message: 'Origin is not allowed.'});
      return;
    }
    if (origin && origins.includes(origin)) {
      res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Vary', 'Origin');
      res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
      res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
    }
    if (req.method === 'OPTIONS') {
      res.status(204).end();
      return;
    }
    next();
  });

  app.get('/health/live', (_req, res) => {
    res.status(200).json({ok: true, status: 'live'});
  });

  app.get('/health/ready', async (_req, res) => {
    try {
      await initializeJobStore();
      res.status(200).json({ok: true, status: 'ready'});
    } catch {
      res.status(503).json({ok: false, status: 'not_ready', message: 'Persistent job storage is unavailable or not configured.'});
    }
  });

  app.use(createApiMiddleware());

  const frontendDirectory = path.resolve(process.cwd(), 'dist');
  app.use(express.static(frontendDirectory, {index: false}));
  app.get(/^(?!\/api\/|\/health\/).*/, (_req, res, next) => {
    res.sendFile(path.join(frontendDirectory, 'index.html'), (error) => {
      if (error) next(error);
    });
  });

  app.use((req, res) => {
    res.status(404).json({ok: false, message: 'Route not found.'});
  });

  app.use((error: Error, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
    console.error(JSON.stringify({
      timestamp: new Date().toISOString(),
      level: 'error',
      event: 'unhandled_http_error',
      message: error.message,
    }));
    if (!res.headersSent) res.status(500).json({ok: false, message: 'Internal server error.'});
  });

  return app;
}

function isLoopbackHost(host: string): boolean {
  return host === 'localhost' || host === '::1' || /^127\./.test(host);
}

/** Refuses unsafe combinations before the server accepts traffic. */
export function assertSafeStartupConfiguration(host: string, env: NodeJS.ProcessEnv = process.env): void {
  const auth = loadAuthConfig(env);
  if (auth.mode === 'disabled' && !isLoopbackHost(host)) {
    throw new Error('DATABRIDGE_AUTH_DISABLED=true is only allowed when HOST is a loopback address.');
  }
  if (auth.mode === 'unconfigured') {
    throw new Error('Set DATABRIDGE_API_TOKENS before starting the backend (or DATABRIDGE_AUTH_DISABLED=true with a loopback HOST for local development).');
  }
  parseAllowedOrigins(env.CORS_ORIGINS);
  parseAllowedDatabaseHosts(env.DATABRIDGE_ALLOWED_DB_HOSTS);
  const tlsMode = getDatabaseTlsMode(env);
  if (tlsMode !== 'verify') {
    console.warn(JSON.stringify({
      timestamp: new Date().toISOString(),
      level: 'warn',
      event: 'database_tls_not_verified',
      mode: tlsMode,
      message: 'Database TLS certificate verification is off. Use DATABRIDGE_DB_TLS=verify outside local development.',
    }));
  }
}

export async function startBackend(): Promise<void> {
  const port = Number(process.env.PORT ?? 3001);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error('PORT must be an integer between 1 and 65535.');
  }
  const host = process.env.HOST ?? '127.0.0.1';
  assertSafeStartupConfiguration(host);
  await initializeJobStore();
  const app = createBackendApp();
  const server = app.listen(port, host, () => {
    console.log(JSON.stringify({
      timestamp: new Date().toISOString(),
      level: 'info',
      event: 'backend_listening',
      host,
      port,
    }));
  });

  const shutdown = (signal: string) => {
    server.close((error) => {
      if (error) {
        console.error(JSON.stringify({timestamp: new Date().toISOString(), level: 'error', event: 'backend_shutdown_failed', signal, message: error.message}));
        process.exitCode = 1;
      }
    });
  };
  process.once('SIGINT', () => shutdown('SIGINT'));
  process.once('SIGTERM', () => shutdown('SIGTERM'));
}

const entryPath = process.argv[1] ? path.resolve(process.argv[1]) : '';
if (entryPath && fileURLToPath(import.meta.url) === entryPath) {
  // Environment files are loaded only by the entry point, so importing this module (tests,
  // tooling) never pulls developer secrets into the process.
  dotenv.config({path: ['.env.local', '.env'], quiet: true});
  void startBackend().catch((error: unknown) => {
    console.error(JSON.stringify({
      timestamp: new Date().toISOString(),
      level: 'error',
      event: 'backend_startup_failed',
      message: error instanceof Error ? error.message : 'Backend startup failed.',
    }));
    process.exitCode = 1;
  });
}
