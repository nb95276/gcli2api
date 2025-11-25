import { buildServer } from './server.js';
import { initDb } from './db/pool.js';
import { config } from './config.js';
import { logger } from './logger.js';

async function main() {
  try {
    await initDb();
    const app = await buildServer();
    await app.listen({ port: config.port, host: '0.0.0.0' });
    logger.info({ port: config.port }, 'gcli2api server is running');
  } catch (error) {
    logger.error({ err: error }, 'Failed to start server');
    process.exitCode = 1;
  }
}

main();
