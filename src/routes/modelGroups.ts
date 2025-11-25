import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import {
  ModelGroupService,
  type CreateModelGroupInput,
  type UpdateModelGroupInput,
} from '../services/modelGroupService.js';

const createGroupSchema = z.object({
  name: z.string().min(1, '分组名称不能为空'),
  description: z.string().optional().nullable(),
  models: z.array(z.string().min(1, '模型 ID 不能为空')).min(1),
});

const updateGroupSchema = z.object({
  name: z.string().min(1, '分组名称不能为空').optional(),
  description: z.string().optional().nullable(),
  models: z.array(z.string().min(1, '模型 ID 不能为空')).optional(),
});

export async function registerModelGroupRoutes(app: FastifyInstance) {
  const service = new ModelGroupService();

  app.get('/api/model-groups', async () => {
    return await service.listGroups();
  });

  app.post('/api/model-groups', async (request, reply) => {
    const body = createGroupSchema.parse(request.body ?? {}) as CreateModelGroupInput;
    const group = await service.createGroup(body);
    reply.code(201);
    return group;
  });

  app.patch('/api/model-groups/:id', async (request, reply) => {
    const params = request.params as { id: string };
    const body = updateGroupSchema.parse(request.body ?? {}) as UpdateModelGroupInput;
    const group = await service.updateGroup(params.id, body);
    reply.code(200);
    return group;
  });

  app.delete('/api/model-groups/:id', async (request, reply) => {
    const params = request.params as { id: string };
    await service.deleteGroup(params.id);
    reply.code(204).send();
  });
}
