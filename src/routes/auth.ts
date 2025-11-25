import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { AuthService } from '../services/authService.js';

const callbackSchema = z.object({
  sessionId: z.string().uuid(),
  callbackUrl: z.string().url(),
});

export async function registerAuthRoutes(app: FastifyInstance) {
  const service = new AuthService();

  app.post('/api/accounts/:id/auth/link', async (request) => {
    const params = request.params as { id: string };
    return await service.startAuthentication(params.id);
  });

  app.post('/api/accounts/:id/auth/callback', async (request) => {
    const params = request.params as { id: string };
    const body = callbackSchema.parse(request.body);
    return await service.completeAuthentication({
      accountId: params.id,
      sessionId: body.sessionId,
      callbackUrl: body.callbackUrl,
    });
  });

  app.post('/api/accounts/:id/auth/repair', async (request) => {
    const params = request.params as { id: string };
    return await service.repairAuthorization(params.id);
  });
}
