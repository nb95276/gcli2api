import type { Agent } from 'node:http';
import { ProxyAgent } from 'proxy-agent';
import dns from 'node:dns';

const cache = new Map<string, Agent>();
let customDnsConfigured = false;

function applyCustomDnsServers() {
  if (customDnsConfigured) return;
  const envValue = process.env['DNS_SERVERS'];
  if (!envValue) return;
  const servers = envValue
    .split(',')
    .map((value) => value.trim())
    .filter(Boolean);
  if (!servers.length) return;
  try {
    dns.setServers(servers);
    customDnsConfigured = true;
  } catch (error) {
    // Invalid server list; ignore and continue with default DNS resolution.
    // Logging is intentionally skipped to avoid noisy startup.
  }
}

export function getProxyAgent(proxyUrl?: string): Agent | undefined {
  applyCustomDnsServers();
  if (!proxyUrl) {
    return undefined;
  }
  if (!cache.has(proxyUrl)) {
    cache.set(
      proxyUrl,
      new ProxyAgent({
        getProxyForUrl: () => proxyUrl,
      }),
    );
  }
  return cache.get(proxyUrl);
}
