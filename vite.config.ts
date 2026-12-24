import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import {defineConfig, loadEnv} from 'vite';
import {testDbConnectionPlugin} from './testDbConnectionPlugin.js';

export default defineConfig(({mode}) => {
  // Server-side settings for the API middleware mounted in dev/preview. Only DATABRIDGE_* and
  // CORS_ORIGINS are copied into process.env; none of these are exposed to browser code
  // (only VITE_* variables are bundled).
  const env = loadEnv(mode, '.', '');
  for (const [key, value] of Object.entries(env)) {
    if ((key.startsWith('DATABRIDGE_') || key === 'CORS_ORIGINS') && value && process.env[key] === undefined) {
      process.env[key] = value;
    }
  }
  return {
    plugins: [react(), tailwindcss(), testDbConnectionPlugin()],
    server: {
      // Loopback only by default: the dev server mounts the migration API.
      host: '127.0.0.1',
    },
    preview: {
      host: '127.0.0.1',
    },
  };
});
