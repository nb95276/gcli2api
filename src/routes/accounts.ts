import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { AccountService } from '../services/accountService.js';
import { TokenService } from '../services/tokenService.js';
import { UserTierId } from '../gemini/codeAssistTypes.js';

const proxySchema = z
  .string()
  .regex(
    /^(https?|socks[45]?):\/\//i,
    'Proxy must start with http(s):// or socks://',
  );

const createAccountSchema = z.object({
  label: z.string().min(1),
  proxyUrl: proxySchema.optional(),
});

const updateProxySchema = z.object({
  proxyUrl: proxySchema.optional().nullable(),
});

const updateStateSchema = z
  .object({
    enabled: z.boolean().optional(),
    resetHealth: z.boolean().optional(),
  })
  .refine(
    (data) => typeof data.enabled === 'boolean' || data.resetHealth === true,
    { message: 'No state change provided' },
  );

const updateProjectSchema = z.object({
  projectId: z
    .string()
    .regex(/^[a-z][a-z0-9\-]{4,29}$/i, '无效的 GCP 项目 ID')
    .optional()
    .nullable(),
});

const updateTierSchema = z.object({
  tier: z.nativeEnum(UserTierId).optional().nullable(),
});
const importJsonSchema = z.object({}).passthrough();
const updateModelGroupsSchema = z.object({
  groupIds: z.array(z.string().uuid()).optional().default([]),
});

export async function registerAccountRoutes(app: FastifyInstance) {
  const service = new AccountService();
  const tokens = new TokenService();

  app.get('/api/accounts', async () => {
    return await service.listAccounts();
  });

  app.post('/api/accounts', async (request, reply) => {
    const body = createAccountSchema.parse(request.body);
    const account = await service.createAccount(body.label, body.proxyUrl);
    reply.code(201);
    return account;
  });

  app.patch('/api/accounts/:id/proxy', async (request, reply) => {
    const params = request.params as { id: string };
    const body = updateProxySchema.parse(request.body ?? {});
    const account = await service.updateProxy(
      params.id,
      body.proxyUrl ?? undefined,
    );
    reply.code(200);
    return account;
  });

  app.patch('/api/accounts/:id/project', async (request, reply) => {
    const params = request.params as { id: string };
    const body = updateProjectSchema.parse(request.body ?? {});
    const account = await service.updateDesiredProject(
      params.id,
      body.projectId ?? null,
    );
    reply.code(200);
    return account;
  });

  app.patch('/api/accounts/:id/tier', async (request, reply) => {
    const params = request.params as { id: string };
    const body = updateTierSchema.parse(request.body ?? {});
    const account = await service.updateTierPreference(
      params.id,
      body.tier ?? null,
    );
    reply.code(200);
    return account;
  });

  app.patch('/api/accounts/:id/model-groups', async (request, reply) => {
    const params = request.params as { id: string };
    const body = updateModelGroupsSchema.parse(request.body ?? {});
    await service.assignModelGroups(params.id, body.groupIds ?? []);
    reply.code(204).send();
  });

  app.patch('/api/accounts/:id/state', async (request, reply) => {
    const params = request.params as { id: string };
    const body = updateStateSchema.parse(request.body ?? {});
    let summary = null;
    if (typeof body.enabled === 'boolean') {
      summary = await service.setEnabled(params.id, body.enabled);
    }
    if (body.resetHealth) {
      summary = await service.resetHealth(params.id);
    }
    reply.code(200);
    return summary;
  });

  app.delete('/api/accounts/:id', async (request, reply) => {
    const params = request.params as { id: string };
    await service.deleteAccount(params.id);
    reply.code(204);
  });

  app.post('/api/accounts/:id/credentials/import', async (request, reply) => {
    const params = request.params as { id: string };
    const payload = importJsonSchema.parse(request.body ?? {});
    await tokens.importAuthorizedUserJson(params.id, payload);
    reply.code(204);
  });

  app.get('/api/accounts/:id/credentials/export', async (request) => {
    const params = request.params as { id: string };
    return await tokens.exportAuthorizedUserJson(params.id);
  });
}
