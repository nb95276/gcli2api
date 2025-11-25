import { createRequire } from 'node:module';

const GOOGLE_API_CLIENT_PRODUCT = 'google-api-nodejs-client';
const DEFAULT_GOOGLE_API_CLIENT_VERSION = '9.15.1';
const require = createRequire(import.meta.url);

let cachedGoogleApiClientUserAgent: string | null = null;

function getGoogleApiClientVersion(): string {
  const envOverride = process.env['GOOGLE_API_CLIENT_VERSION']?.trim();
  if (envOverride) {
    return envOverride;
  }
  try {
    // Prefer the google-auth-library version when it matches the Gemini CLI major.
    const pkg = require('google-auth-library/package.json') as {
      version?: string;
    };
    const detected = pkg?.version;
    if (detected && typeof detected === 'string') {
      const defaultMajor = DEFAULT_GOOGLE_API_CLIENT_VERSION.split('.')[0];
      const detectedMajor = detected.split('.')[0];
      if (detectedMajor === defaultMajor) {
        return detected;
      }
    }
  } catch {
    /* ignore resolution errors and fall back */
  }
  return DEFAULT_GOOGLE_API_CLIENT_VERSION;
}

function getGoogleApiClientUserAgent(): string {
  if (!cachedGoogleApiClientUserAgent) {
    cachedGoogleApiClientUserAgent = `${GOOGLE_API_CLIENT_PRODUCT}/${getGoogleApiClientVersion()}`;
  }
  return cachedGoogleApiClientUserAgent;
}

function buildBaseGeminiUserAgent(): string {
  const version = process.env['CLI_VERSION']?.trim() || process.version;
  return `GeminiCLI/${version} (${process.platform}; ${process.arch})`;
}

export function buildGeminiUserAgent(): string {
  return buildBaseGeminiUserAgent();
}

export function buildGoogleApiHeaders(
  baseUserAgent?: string,
): Record<string, string> {
  const googleApiUserAgent = getGoogleApiClientUserAgent();
  const userAgent = baseUserAgent
    ? baseUserAgent.includes(`${GOOGLE_API_CLIENT_PRODUCT}/`)
      ? baseUserAgent
      : `${baseUserAgent} ${googleApiUserAgent}`
    : googleApiUserAgent;
  const nodeVersion = process.version.replace(/^v/, '');
  return {
    'User-Agent': userAgent,
    'x-goog-api-client': `gl-node/${nodeVersion}`,
  };
}
