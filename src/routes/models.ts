import type { FastifyInstance } from 'fastify';
import { SUPPORTED_MODELS } from '../constants/models.js';

export async function registerModelRoutes(app: FastifyInstance) {
  app.get('/api/models', async () => {
    return SUPPORTED_MODELS;
  });
}
