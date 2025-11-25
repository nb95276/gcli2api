import { once } from 'node:events';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { GeminiProxyService } from '../services/geminiProxyService.js';
import { HttpError } from '../utils/errors.js';
import {
  normalizeCountTokensRequest,
  normalizeGenerateContentRequest,
} from '../utils/apiRequestNormalizer.js';
import type {
  CountTokensParameters,
  GenerateContentParameters,
  GenerateContentResponse,
} from '@google/genai';

export async function registerGeminiRoutes(app: FastifyInstance) {
  const service = new GeminiProxyService();

  app.post('/raw/models/:modelSegment', async (request, reply) => {
    return await handleRawRoute(service, request, reply);
  });

  app.post('/raw/models/:model/generateContent', async (request, reply) => {
    const params = request.params as { model: string };
    const rewritten = {
      params: { modelSegment: `${params.model}:generateContent` },
      headers: request.headers,
      body: request.body,
      query: request.query,
    } as unknown as FastifyRequest;
    return await handleRawRoute(service, rewritten, reply);
  });

  app.post(
    '/raw/models/:model/streamGenerateContent',
    async (request, reply) => {
      const params = request.params as { model: string };
      const rewritten = {
        params: { modelSegment: `${params.model}:streamGenerateContent` },
        headers: request.headers,
        body: request.body,
        query: request.query,
      } as unknown as FastifyRequest;
      return await handleRawRoute(service, rewritten, reply);
    },
  );

  app.post('/v1beta/models/:modelSegment', async (request, reply) => {
    return await handleRawRoute(service, request, reply);
  });

  app.post('/v1/models/:modelSegment', async (request, reply) => {
    return await handleRawRoute(service, request, reply);
  });
}

async function handleRawRoute(
  service: GeminiProxyService,
  request: FastifyRequest,
  reply: FastifyReply,
) {
  const params = request.params as { modelSegment: string };
  const [rawModel, method = 'generateContent'] = params.modelSegment.split(':');

  if (method === 'generateContent') {
    const body = request.body as GenerateContentParameters;
    const payload = ensureModel(body, rawModel);
    const normalized = normalizeGenerateContentRequest(payload);
    return await service.generateContent(normalized);
  }
  if (method === 'countTokens') {
    const body = request.body as CountTokensParameters;
    const payload = ensureModel(body, rawModel);
    const normalized = normalizeCountTokensRequest(payload);
    return await service.countTokens(normalized);
  }
  if (method === 'streamGenerateContent') {
    const body = request.body as GenerateContentParameters;
    const payload = ensureModel(body, rawModel);
    const normalized = normalizeGenerateContentRequest(payload);
    const stream = await service.streamGenerateContent(normalized);
    return await forwardSse(stream, reply);
  }
  throw new HttpError(`Unsupported method: ${method}`, 404);
}

function ensureModel<T extends { model?: string }>(
  payload: T,
  fallbackModel: string,
): T & { model: string } {
  if (payload?.model) {
    return payload as T & { model: string };
  }
  return { ...payload, model: fallbackModel } as T & { model: string };
}

async function forwardSse(
  stream: AsyncGenerator<GenerateContentResponse>,
  reply: FastifyReply,
) {
  reply.raw.setHeader('Content-Type', 'text/event-stream');
  reply.raw.setHeader('Cache-Control', 'no-cache');
  reply.raw.setHeader('Connection', 'keep-alive');
  reply.raw.flushHeaders?.();

  const writeChunk = async (payload: string): Promise<boolean> => {
    const res = reply.raw;
    if (res.destroyed || res.writableEnded) {
      return false;
    }
    if (!res.write(payload)) {
      await once(res, 'drain');
    }
    return true;
  };
  const closeStream = async () => {
    if (typeof stream.return === 'function') {
      try {
        await stream.return(undefined);
      } catch {
        // best effort
      }
    }
  };

  try {
    for await (const chunk of stream) {
      const keepGoing = await writeChunk(`data: ${JSON.stringify(chunk)}\n\n`);
      if (!keepGoing) {
        return reply;
      }
    }
    await writeChunk('data: [DONE]\n\n');
  } catch (error) {
    await writeChunk(
      `data: ${JSON.stringify({
        error: { message: (error as Error).message },
      })}\n\n`,
    );
  } finally {
    await closeStream();
    if (!reply.raw.writableEnded && !reply.raw.destroyed) {
      reply.raw.end();
    }
  }
  return reply;
}
