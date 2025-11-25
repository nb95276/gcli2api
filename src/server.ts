import Fastify from 'fastify';
import fastifyStatic from '@fastify/static';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { fastifyLoggerOptions, logger } from './logger.js';
import { registerAccountRoutes } from './routes/accounts.js';
import { registerAuthRoutes } from './routes/auth.js';
import { registerGeminiRoutes } from './routes/gemini.js';
import { registerStatsRoutes } from './routes/stats.js';
import { registerModelGroupRoutes } from './routes/modelGroups.js';
import { registerModelRoutes } from './routes/models.js';
import { HttpError } from './utils/errors.js';

export async function buildServer() {
  const app = Fastify({
    logger: fastifyLoggerOptions,
    disableRequestLogging: false,
  });

  app.get('/healthz', async () => ({ ok: true }));

  await registerAccountRoutes(app);
  await registerAuthRoutes(app);
  await registerGeminiRoutes(app);
  await registerStatsRoutes(app);
  await registerModelGroupRoutes(app);
  await registerModelRoutes(app);

  const publicDir = path.join(
    path.dirname(fileURLToPath(import.meta.url)),
    '../public',
  );
  await app.register(fastifyStatic, {
    root: publicDir,
    prefix: '/',
    index: ['index.html'],
  });

  app.setErrorHandler((error, _request, reply) => {
    if (error instanceof HttpError) {
      const statusCode =
        typeof error.statusCode === 'number' ? error.statusCode : 500;
      const payload =
        extractGoogleErrorPayload(error, statusCode) ??
        buildGoogleErrorPayload(error.message, statusCode);
      reply.status(statusCode).send(payload);
      return;
    }
    logger.error({ err: error }, 'Unhandled error');
    const statusCode =
      typeof (error as { statusCode?: number }).statusCode === 'number'
        ? (error as { statusCode: number }).statusCode
        : 500;
    const message =
      typeof (error as Error).message === 'string' && (error as Error).message
        ? (error as Error).message
        : 'Internal server error';
    reply.status(statusCode).send(buildGoogleErrorPayload(message, statusCode));
  });

  return app;
}

interface GoogleErrorPayload {
  error: {
    code: number;
    message: string;
    status?: string;
    details?: unknown;
  };
}

function extractGoogleErrorPayload(
  error: HttpError,
  fallbackStatus: number,
): GoogleErrorPayload | null {
  if (isGoogleErrorPayload(error.parsedBody)) {
    return normalizeGoogleErrorPayload(error.parsedBody, error, fallbackStatus);
  }
  if (typeof error.body === 'string') {
    try {
      const parsed = JSON.parse(error.body) as unknown;
      if (isGoogleErrorPayload(parsed)) {
        return normalizeGoogleErrorPayload(parsed, error, fallbackStatus);
      }
    } catch {
      // ignored
    }
  }
  return null;
}

function normalizeGoogleErrorPayload(
  payload: GoogleErrorPayload,
  error: HttpError,
  fallbackStatus: number,
): GoogleErrorPayload {
  const normalized: GoogleErrorPayload = {
    error: { ...payload.error },
  };
  if (
    typeof normalized.error.code !== 'number' ||
    Number.isNaN(normalized.error.code)
  ) {
    normalized.error.code = fallbackStatus;
  }
  if (
    typeof normalized.error.message !== 'string' ||
    !normalized.error.message
  ) {
    normalized.error.message = error.message;
  }
  if (
    typeof normalized.error.status !== 'string' ||
    !normalized.error.status
  ) {
    normalized.error.status = mapHttpStatusToRpc(normalized.error.code);
  }
  return normalized;
}

function buildGoogleErrorPayload(
  message: string,
  statusCode: number,
): GoogleErrorPayload {
  return {
    error: {
      code: statusCode,
      message,
      status: mapHttpStatusToRpc(statusCode),
    },
  };
}

function isGoogleErrorPayload(value: unknown): value is GoogleErrorPayload {
  if (!value || typeof value !== 'object') {
    return false;
  }
  const candidate = value as { error?: unknown };
  if (!candidate.error || typeof candidate.error !== 'object') {
    return false;
  }
  return true;
}

const HTTP_STATUS_TO_RPC: Record<number, string> = {
  400: 'INVALID_ARGUMENT',
  401: 'UNAUTHENTICATED',
  403: 'PERMISSION_DENIED',
  404: 'NOT_FOUND',
  409: 'ABORTED',
  412: 'FAILED_PRECONDITION',
  429: 'RESOURCE_EXHAUSTED',
  499: 'CANCELLED',
  500: 'INTERNAL',
  501: 'UNIMPLEMENTED',
  503: 'UNAVAILABLE',
  504: 'DEADLINE_EXCEEDED',
};

function mapHttpStatusToRpc(status: number): string {
  return HTTP_STATUS_TO_RPC[status] ?? (status >= 500 ? 'INTERNAL' : 'UNKNOWN');
}
