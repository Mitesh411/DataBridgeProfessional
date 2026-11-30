import type {Plugin} from 'vite';
import {createApiMiddleware} from './backend/api.js';

export function testDbConnectionPlugin(): Plugin {
  return {
    name: 'test-db-connection',
    configureServer(server) {
      server.middlewares.use(createApiMiddleware());
    },
    configurePreviewServer(server) {
      server.middlewares.use(createApiMiddleware());
    },
  };
}
