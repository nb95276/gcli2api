import fetch, { Headers, type RequestInit } from 'node-fetch';
import { logger } from '../logger.js';
import { HttpError } from '../utils/errors.js';
import { getProxyAgent } from '../utils/proxy.js';
import {
  buildGeminiUserAgent,
  buildGoogleApiHeaders,
} from '../utils/userAgent.js';

const RESOURCE_MANAGER_API_URL =
  process.env.RESOURCE_MANAGER_API_URL ??
  'https://cloudresourcemanager.googleapis.com';
const SERVICE_USAGE_API_URL =
  process.env.SERVICE_USAGE_API_URL ?? 'https://serviceusage.googleapis.com';
const REQUIRED_SERVICES = (
  process.env.GEMINI_REQUIRED_SERVICES ??
  'cloudaicompanion.googleapis.com,geminicloudassist.googleapis.com'
)
  .split(',')
  .map((value) => value.trim())
  .filter(Boolean);
const SERVICE_USAGE_OPERATION_POLL_INTERVAL_MS = 2_000;
const SERVICE_USAGE_OPERATION_TIMEOUT_MS = 5 * 60 * 1_000;

export interface ProjectInfo {
  projectId: string;
  projectNumber: string;
  displayName?: string | null;
  lifecycleState: string;
}

export interface ProjectSelection extends ProjectInfo {
  source: 'desired' | 'existing' | 'auto';
}

export class ProjectAutomationService {
  async selectProject(params: {
    accessToken: string;
    desiredProjectId?: string | null;
    fallbackProjectId?: string | null;
    proxyUrl?: string;
    allowAutoDetection?: boolean;
  }): Promise<ProjectSelection> {
    const { accessToken, proxyUrl } = params;

    if (params.desiredProjectId) {
      const project = await this.fetchProject(
        accessToken,
        params.desiredProjectId,
        proxyUrl,
      );
      return { ...project, source: 'desired' };
    }

    if (params.fallbackProjectId) {
      const project = await this.fetchProject(
        accessToken,
        params.fallbackProjectId,
        proxyUrl,
      );
      return { ...project, source: 'existing' };
    }

    if (params.allowAutoDetection === false) {
      throw new HttpError(
        'No Google Cloud project id is configured for this account. Please set a project id in the UI.',
        400,
      );
    }

    const projects = await this.listProjects(accessToken, proxyUrl);
    if (!projects.length) {
      throw new HttpError(
        'No accessible Google Cloud projects were found for this account.',
        400,
      );
    }
    const selected = selectDefaultProject(projects);
    if (!selected) {
      throw new HttpError(
        'Unable to select a default project. Please set an explicit project id.',
        400,
      );
    }
    logger.info(
      {
        projectId: selected.projectId,
        projectNumber: selected.projectNumber,
        displayName: selected.displayName,
      },
      'Auto-detected Google Cloud project for Gemini account',
    );
    return { ...selected, source: 'auto' };
  }

  async ensureRequiredServices(params: {
    accessToken: string;
    projectId: string;
    projectNumber: string;
    proxyUrl?: string;
  }): Promise<void> {
    for (const service of REQUIRED_SERVICES) {
      await this.ensureServiceEnabled({
        ...params,
        serviceName: service,
      });
    }
  }

  private async ensureServiceEnabled(params: {
    accessToken: string;
    projectId: string;
    projectNumber: string;
    serviceName: string;
    proxyUrl?: string;
  }): Promise<void> {
    const { accessToken, projectId, projectNumber, serviceName, proxyUrl } =
      params;
    const name = `projects/${projectNumber}/services/${serviceName}`;
    try {
      const status = await this.requestJson<{
        state?: string;
      }>(
        `${SERVICE_USAGE_API_URL}/v1/${name}`,
        accessToken,
        { method: 'GET' },
        proxyUrl,
      );
      if (status.state === 'ENABLED') {
        logger.debug(
          { projectId, serviceName },
          'Service already enabled for project',
        );
        return;
      }
    } catch (error) {
      if (!(error instanceof HttpError) || error.statusCode !== 404) {
        throw error;
      }
      // 404 means the API has not been enabled yet; continue to enable.
    }

    logger.info(
      { projectId, serviceName },
      'Enabling Google Cloud service for Gemini account',
    );
    const operation = await this.requestJson<GoogleOperation>(
      `${SERVICE_USAGE_API_URL}/v1/${name}:enable`,
      accessToken,
      { method: 'POST', body: '{}' },
      proxyUrl,
    );
    if (operation.done) {
      this.assertServiceOperationSucceeded(operation, projectId, serviceName);
      logger.debug(
        { projectId, serviceName },
        'Google Cloud service enabled for project',
      );
      return;
    }
    if (!operation.name) {
      throw new HttpError(
        `Service Usage API did not return an operation name when enabling ${serviceName} for project ${projectId}.`,
        500,
      );
    }
    const finalOperation = await this.waitForServiceOperationCompletion(
      operation.name,
      accessToken,
      projectId,
      serviceName,
      proxyUrl,
    );
    this.assertServiceOperationSucceeded(
      finalOperation,
      projectId,
      serviceName,
    );
    logger.debug(
      { projectId, serviceName },
      'Google Cloud service enabled for project',
    );
  }

  private async fetchProject(
    accessToken: string,
    projectId: string,
    proxyUrl?: string,
  ): Promise<ProjectInfo> {
    try {
      const project = await this.requestJson<any>(
        `${RESOURCE_MANAGER_API_URL}/v1/projects/${projectId}`,
        accessToken,
        { method: 'GET' },
        proxyUrl,
      );
      return mapProject(project);
    } catch (error) {
      if (error instanceof HttpError && error.statusCode === 404) {
        throw new HttpError(
          `Project ${projectId} does not exist or is not accessible.`,
          404,
        );
      }
      throw error;
    }
  }

  private async listProjects(
    accessToken: string,
    proxyUrl?: string,
  ): Promise<ProjectInfo[]> {
    const projects: ProjectInfo[] = [];
    let pageToken: string | undefined;
    do {
      const url = new URL(`${RESOURCE_MANAGER_API_URL}/v1/projects`);
      url.searchParams.set('pageSize', '200');
      if (pageToken) {
        url.searchParams.set('pageToken', pageToken);
      }
      const response = await this.requestJson<{
        projects?: any[];
        nextPageToken?: string;
      }>(url.toString(), accessToken, { method: 'GET' }, proxyUrl);
      for (const project of response.projects ?? []) {
        try {
          projects.push(mapProject(project));
        } catch (error) {
          logger.warn(
            { err: error, raw: project },
            'Skip malformed Google Cloud project entry',
          );
        }
      }
      pageToken = response.nextPageToken;
    } while (pageToken);
    return projects.filter(
      (project) => project.lifecycleState === 'ACTIVE',
    );
  }

  private async waitForServiceOperationCompletion(
    operationName: string,
    accessToken: string,
    projectId: string,
    serviceName: string,
    proxyUrl?: string,
  ): Promise<GoogleOperation> {
    const normalizedName = operationName.startsWith('operations/')
      ? operationName
      : `operations/${operationName}`;
    const deadline = Date.now() + SERVICE_USAGE_OPERATION_TIMEOUT_MS;
    while (true) {
      const operation = await this.requestJson<GoogleOperation>(
        `${SERVICE_USAGE_API_URL}/v1/${normalizedName}`,
        accessToken,
        { method: 'GET' },
        proxyUrl,
      );
      if (operation.done) {
        return operation;
      }
      if (Date.now() >= deadline) {
        throw new HttpError(
          `Timed out enabling Google Cloud service ${serviceName} for project ${projectId}.`,
          504,
        );
      }
      await sleep(SERVICE_USAGE_OPERATION_POLL_INTERVAL_MS);
    }
  }

  private assertServiceOperationSucceeded(
    operation: GoogleOperation,
    projectId: string,
    serviceName: string,
  ): void {
    if (operation.error) {
      const message =
        operation.error.message ??
        `Failed to enable Google Cloud service ${serviceName} for project ${projectId}.`;
      throw new HttpError(message, 500, undefined, operation);
    }
  }

  private async requestJson<T>(
    url: string,
    accessToken: string,
    init: RequestInit,
    proxyUrl?: string,
  ): Promise<T> {
    const headers = new Headers(init.headers ?? {});
    const apiHeaders = buildGoogleApiHeaders(buildGeminiUserAgent());
    headers.set('Authorization', `Bearer ${accessToken}`);
    headers.set('User-Agent', apiHeaders['User-Agent']);
    headers.set('x-goog-api-client', apiHeaders['x-goog-api-client']);
    headers.set('Accept', 'application/json');
    if (init.body && !headers.has('Content-Type')) {
      headers.set('Content-Type', 'application/json');
    }
    const response = await fetch(url, {
      ...init,
      headers,
      agent: getProxyAgent(proxyUrl),
    });
    const text = await response.text();
    let parsed: unknown;
    if (text) {
      try {
        parsed = JSON.parse(text);
      } catch {
        parsed = undefined;
      }
    }
    if (!response.ok) {
      const message =
        (parsed &&
          typeof parsed === 'object' &&
          (parsed as any).error?.message) ||
        text ||
        `Google API request failed with ${response.status}`;
      throw new HttpError(message, response.status, text, parsed);
    }
    if (!text) {
      return {} as T;
    }
    return parsed as T;
  }
}

function mapProject(project: any): ProjectInfo {
  if (!project?.projectId) {
    throw new Error('Project is missing projectId');
  }
  const projectNumber = project.projectNumber ?? project.project_id;
  if (!projectNumber) {
    throw new Error('Project is missing projectNumber');
  }
  return {
    projectId: project.projectId,
    projectNumber: String(projectNumber),
    displayName: project.displayName ?? project.name ?? null,
    lifecycleState: project.lifecycleState ?? 'LIFECYCLE_STATE_UNSPECIFIED',
  };
}

function selectDefaultProject(projects: ProjectInfo[]): ProjectInfo | null {
  if (!projects.length) return null;
  for (const project of projects) {
    const id = project.projectId.toLowerCase();
    const name = (project.displayName ?? '').toLowerCase();
    if (id.includes('default') || name.includes('default')) {
      return project;
    }
  }
  return projects[0] ?? null;
}

interface GoogleOperation {
  name: string;
  done?: boolean;
  error?: {
    message?: string;
    code?: number;
    details?: unknown;
  };
  response?: unknown;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
