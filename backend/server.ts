import dotenv from 'dotenv';
import express, {type Express} from 'express';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {createApiMiddleware} from './api.js';
import {initializeJobStore} from '../migrationJobStore.js';

dotenv.config({path: ['.env.local', '.env']});

const origins = (process.env.CORS_ORIGINS ?? '')
  .split(',')
  .map((origin) => origin.trim())
  .filter(Boolean);

for (const origin of origins) {
  const parsed = new URL(origin);
  if (parsed.origin !== origin || !['http:', 'https:'].includes(parsed.protocol)) {
    throw new Error(`CORS_ORIGINS contains an invalid origin: ${origin}`);
  }
}

export function createBackendApp(): Express {
  const app = express();
  app.disable('x-powered-by');

  app.use((req, res, next) => {
    const origin = req.headers.origin;
    if (origin && !origins.includes(origin)) {
      res.status(403).json({ok: false, message: 'Origin is not allowed.'});
      return;
    }
    if (origin) {
      res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Vary', 'Origin');
      res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
      res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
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

export async function startBackend(): Promise<void> {
  await initializeJobStore();
  const port = Number(process.env.PORT ?? 3001);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error('PORT must be an integer between 1 and 65535.');
  }
  const host = process.env.HOST ?? '127.0.0.1';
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
