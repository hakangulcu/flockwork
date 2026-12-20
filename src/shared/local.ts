// Shared helpers for local model accounts (Ollama on this Mac or a server address).

import type { PermissionMode } from './protocol.js';

export const DEFAULT_OLLAMA_URL = 'http://127.0.0.1:11434';
export const DEFAULT_LOCAL_CONTEXT_WINDOW = 65_536;
export const DEFAULT_OLLAMA_CONCURRENT = 1;
export const DEFAULT_SERVER_CONCURRENT = 4;
export const LOCAL_CONTEXT_WARN_PCT = 75;
export const LOCAL_CONTEXT_BLOCK_PCT = 85;
export const LOCAL_MAX_TURN_REFUSALS = 3;

function stripHost(hostname: string): string {
  const lower = hostname.trim().toLowerCase();
  return lower.startsWith('[') && lower.endsWith(']') ? lower.slice(1, -1) : lower;
}

function parseIpv4(host: string): [number, number, number, number] | null {
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
  if (!m) return null;
  const parts = [Number(m[1]), Number(m[2]), Number(m[3]), Number(m[4])] as const;
  if (parts.some((n) => n > 255)) return null;
  return [parts[0], parts[1], parts[2], parts[3]];
}

// True when the host points at this Mac (loopback).
export function isThisMacHost(hostname: string): boolean {
  const h = stripHost(hostname);
  if (h === 'localhost' || h === 'localhost.localdomain' || h === '::1' || h === '0:0:0:0:0:0:0:1') return true;
  const ipv4 = parseIpv4(h);
  return ipv4 !== null && ipv4[0] === 127;
}

// True when the host is on this Mac or a private/link-local network (RFC 1918, link-local, ULA, .local).
export function isLocalNetworkHost(hostname: string): boolean {
  const h = stripHost(hostname);
  if (isThisMacHost(h)) return true;
  if (h.endsWith('.local') && !h.includes('..')) return true;
  const ipv4 = parseIpv4(h);
  if (ipv4) {
    const [a, b] = ipv4;
    if (a === 10) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 169 && b === 254) return true;
    return false;
  }
  if (/^f[cd][0-9a-f]{2}:/i.test(h)) return true; // IPv6 ULA fc00::/7
  if (/^fe[89ab][0-9a-f]:/i.test(h)) return true; // IPv6 link-local fe80::/10
  return false;
}

export type LocalUrlValidation =
  | { ok: true; baseUrl: string; isThisMac: boolean; isLocalNetwork: boolean }
  | { ok: false; error: string };

// Validates and normalizes a local/server base URL.
// Plain http is allowed only on this Mac or the local network; remote hosts require https.
export function validateLocalBaseUrl(raw: string): LocalUrlValidation {
  const trimmed = raw.trim();
  if (!trimmed) {
    return { ok: false, error: `Enter an address, e.g. ${DEFAULT_OLLAMA_URL} or https://llm.company.internal.` };
  }
  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    return { ok: false, error: 'That is not a valid address. Include http:// or https://.' };
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    return { ok: false, error: 'Only http:// and https:// addresses are supported.' };
  }
  if (!url.hostname) {
    return { ok: false, error: 'Enter a host name or IP address.' };
  }
  if (url.username || url.password) {
    return { ok: false, error: 'Do not include credentials in the address.' };
  }
  if (url.search || url.hash) {
    return { ok: false, error: 'Use only the base address without query parameters or fragments.' };
  }
  const thisMac = isThisMacHost(url.hostname);
  const localNet = isLocalNetworkHost(url.hostname);
  if (url.protocol === 'http:' && !localNet) {
    return { ok: false, error: 'Plain http is only allowed on this Mac or the local network; use https for remote hosts.' };
  }
  const baseUrl = `${url.origin}${url.pathname}`.replace(/\/+$/, '');
  return { ok: true, baseUrl, isThisMac: thisMac, isLocalNetwork: localNet };
}

// Permissiveness ordering: manual (Ask first) < accept_edits (Accept edits) < auto (Auto).
export function permissionRank(mode: PermissionMode): number {
  return mode === 'auto' ? 2 : mode === 'accept_edits' ? 1 : 0;
}

export function permissionLabel(mode: PermissionMode): string {
  return mode === 'auto' ? 'Auto' : mode === 'accept_edits' ? 'Accept edits' : 'Ask first';
}

export function contextPct(tokens: number | null | undefined, window: number | null | undefined): number | null {
  if (!tokens || !window || window <= 0) return null;
  return Math.min(100, Math.round((tokens / window) * 100));
}

export function formatDiskSize(bytes: number | null | undefined): string | null {
  if (typeof bytes !== 'number' || !Number.isFinite(bytes) || bytes <= 0) return null;
  if (bytes >= 1024 ** 3) return `${(bytes / 1024 ** 3).toFixed(1)} GB`;
  return `${Math.max(1, Math.round(bytes / 1024 ** 2))} MB`;
}
