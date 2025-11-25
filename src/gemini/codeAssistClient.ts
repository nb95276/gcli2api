import fetch, { type Response as FetchResponse } from 'node-fetch';
import readline from 'node:readline';
import type {
  CaCountTokenRequest,
  CaCountTokenResponse,
  CAGenerateContentRequest,
  CaGenerateContentResponse,
} from './converter.js';
import type {
  ClientMetadata,
  LoadCodeAssistRequest,
  LoadCodeAssistResponse,
  LongRunningOperationResponse,
  OnboardUserRequest,
} from './codeAssistTypes.js';
import { getProxyAgent } from '../utils/proxy.js';
import { HttpError } from '../utils/errors.js';
import { buildGoogleApiHeaders } from '../utils/userAgent.js';
import { logger } from '../logger.js';

const CODE_ASSIST_ENDPOINT =
  process.env.CODE_ASSIST_ENDPOINT ?? 'https://cloudcode-pa.googleapis.com';
const CODE_ASSIST_VERSION = 'v1internal';
const SOCKET_RETRY_ATTEMPTS = Math.max(
  0,
  Number(process.env['UPSTREAM_SOCKET_RETRY_ATTEMPTS'] ?? 0) || 0,
);
const SOCKET_RETRY_DELAY_MS = Math.max(
  0,
  Number(process.env['UPSTREAM_SOCKET_RETRY_DELAY_MS'] ?? 100) || 0,
);

export interface CodeAssistClientOptions {
  proxyUrl?: string;
  userAgent: string;
}

export class CodeAssistHttpClient {
  constructor(
    private readonly tokenProvider: () => Promise<string>,
    private readonly options: CodeAssistClientOptions,
  ) {}

  async generateContent(
    request: CAGenerateContentRequest,
  ): Promise<CaGenerateContentResponse> {
    return await this.post<CaGenerateContentResponse>(
      'generateContent',
      request,
    );
  }

  async countTokens(
    request: CaCountTokenRequest,
  ): Promise<CaCountTokenResponse> {
    return await this.post<CaCountTokenResponse>('countTokens', request);
  }

  async loadCodeAssist(
    request: LoadCodeAssistRequest,
  ): Promise<LoadCodeAssistResponse> {
    return await this.post<LoadCodeAssistResponse>('loadCodeAssist', request);
  }

  async onboardUser(
    request: OnboardUserRequest,
  ): Promise<LongRunningOperationResponse> {
    return await this.post<LongRunningOperationResponse>(
      'onboardUser',
      request,
    );
  }

  async generateContentStream(
    request: CAGenerateContentRequest,
  ): Promise<AsyncGenerator<CaGenerateContentResponse>> {
    return await this.stream<CaGenerateContentResponse>(
      'streamGenerateContent',
      request,
    );
  }

  private async post<T>(method: string, payload: unknown): Promise<T> {
    const token = await this.tokenProvider();
    const headers = {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`,
      ...buildGoogleApiHeaders(this.options.userAgent),
    };
    const response = await this.fetchWithRetry(() =>
      fetch(this.buildUrl(method), {
        method: 'POST',
        headers,
        body: JSON.stringify(payload),
        agent: getProxyAgent(this.options.proxyUrl),
      }),
    );

    if (!response.ok) {
      const body = await response.text();
      let parsed: unknown;
      if (body) {
        try {
          parsed = JSON.parse(body);
        } catch {
          parsed = undefined;
        }
      }
      throw new HttpError(
        `Gemini upstream error ${response.status}`,
        response.status,
        body,
        parsed,
      );
    }
    return (await response.json()) as T;
  }

  private async stream<T>(
    method: string,
    payload: unknown,
  ): Promise<AsyncGenerator<T>> {
    const token = await this.tokenProvider();
    const headers = {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`,
      ...buildGoogleApiHeaders(this.options.userAgent),
    };
    const response = await this.fetchWithRetry(() =>
      fetch(`${this.buildUrl(method)}?alt=sse`, {
        method: 'POST',
        headers,
        body: JSON.stringify(payload),
        agent: getProxyAgent(this.options.proxyUrl),
      }),
    );
    if (!response.ok || !response.body) {
      const text = await response.text();
      let parsed: unknown;
      if (text) {
        try {
          parsed = JSON.parse(text);
        } catch {
          parsed = undefined;
        }
      }
      throw new HttpError(
        `Gemini upstream stream error ${response.status}`,
        response.status,
        text,
        parsed,
      );
    }
    const nodeStream = response.body as unknown as NodeJS.ReadableStream;
    const rl = readline.createInterface({
      input: nodeStream,
      crlfDelay: Infinity,
    });

    async function* iterator(): AsyncGenerator<T> {
      let buffer: string[] = [];
      try {
        for await (const line of rl) {
          if (line.startsWith('data: ')) {
            buffer.push(line.slice(6).trim());
          } else if (line === '') {
            if (buffer.length === 0) continue;
            const chunk = buffer.join('\n');
            buffer = [];
            if (chunk === '[DONE]') {
              break;
            }
            yield JSON.parse(chunk) as T;
          }
        }
      } finally {
        rl.close();
      }
    }

    return iterator();
  }

  private buildUrl(method: string): string {
    return `${CODE_ASSIST_ENDPOINT}/${CODE_ASSIST_VERSION}:${method}`;
  }

  private async fetchWithRetry(
    fn: () => Promise<FetchResponse>,
  ): Promise<FetchResponse> {
    let attempt = 0;
    let lastError: unknown;
    while (attempt <= SOCKET_RETRY_ATTEMPTS) {
      try {
        return await fn();
      } catch (error) {
        lastError = error;
        if (
          attempt === SOCKET_RETRY_ATTEMPTS ||
          !isRetriableSocketError(error)
        ) {
          break;
        }
        attempt += 1;
        if (SOCKET_RETRY_DELAY_MS > 0) {
          await new Promise((resolve) => setTimeout(resolve, SOCKET_RETRY_DELAY_MS));
        }
        logger.warn(
          {
            attempt,
            remaining: SOCKET_RETRY_ATTEMPTS - attempt,
            err: error instanceof Error ? error.message : String(error),
          },
          'Retrying upstream request after socket error',
        );
      }
    }
    throw lastError instanceof Error
      ? lastError
      : new Error('Upstream socket error');
  }
}

export const defaultClientMetadata: ClientMetadata = {
  ideType: 'IDE_UNSPECIFIED',
  platform: 'PLATFORM_UNSPECIFIED',
  pluginType: 'GEMINI',
};

function isRetriableSocketError(error: unknown): boolean {
  if (!error || typeof error !== 'object') {
    return false;
  }
  const code = (error as { code?: unknown }).code;
  if (typeof code === 'string') {
    const upper = code.toUpperCase();
    return [
      'ECONNRESET',
      'ECONNREFUSED',
      'EHOSTUNREACH',
      'ENETUNREACH',
      'ETIMEDOUT',
      'EAI_AGAIN',
      'ECONNABORTED',
      'EPIPE',
      'ERR_SOCKET_CLOSED',
      'ERR_STREAM_PREMATURE_CLOSE',
    ].includes(upper);
  }
  const name = (error as { name?: unknown }).name;
  if (name === 'AbortError') {
    return true;
  }
  return false;
}
