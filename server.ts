import 'dotenv/config';
import { createApp } from './src/app.js';
import { initDb } from './src/store.js';

const PORT = Number(process.env.PORT) || 3000;

async function start() {
  const status = await initDb();
  if (status.warning) {
    console.warn(`CivicFix AI storage backend: ${status.backend} (fallback active)`);
  } else {
    console.log(`CivicFix AI storage backend: ${status.backend}`);
  }

  const app = createApp();
  app.listen(PORT, '0.0.0.0', () => {
    console.log(`CivicFix AI server running at http://0.0.0.0:${PORT}`);
  });
}

start();
