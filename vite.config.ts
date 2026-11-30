import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import path from 'path';
import {defineConfig, loadEnv} from 'vite';
import {testDbConnectionPlugin} from './testDbConnectionPlugin.js';

export default defineConfig(({mode}) => {
  const env = loadEnv(mode, '.', '');
  if (env.DATABRIDGE_JOB_ENCRYPTION_KEY) {
    process.env.DATABRIDGE_JOB_ENCRYPTION_KEY = env.DATABRIDGE_JOB_ENCRYPTION_KEY;
  }
  if (env.DATABRIDGE_DATA_DIR) {
    process.env.DATABRIDGE_DATA_DIR = env.DATABRIDGE_DATA_DIR;
  }
  return {
    plugins: [react(), tailwindcss(), testDbConnectionPlugin()],
    resolve: {
      alias: {
        '@': path.resolve(__dirname, '.'),
      },
    },
    server: {
      // HMR is disabled in AI Studio via DISABLE_HMR env var.
      // Do not modifyâfile watching is disabled to prevent flickering during agent edits.
      hmr: process.env.DISABLE_HMR !== 'true',
    },
  };
});
