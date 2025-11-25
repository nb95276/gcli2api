import type { FastifyInstance } from 'fastify';
import { RequestStatsService } from '../services/requestStatsService.js';

export async function registerStatsRoutes(app: FastifyInstance) {
  const service = new RequestStatsService();

  app.get('/api/stats/requests', async () => {
    return await service.listRequestStats();
  });
}
