import net from 'node:net';
import { FatalError } from '../orchestrator/errors.js';

export interface UrlGuardOptions {
  /** Require HTTPS protocol strictly (default false: allows https: and http:). */
  requireHttps?: boolean;
}

const BLOCKED_EXACT_HOSTS = new Set([
  'localhost',
  '0.0.0.0',
  '::',
  '::1',
  'ip6-localhost',
  'ip6-loopback',
  'metadata',
  'metadata.google.internal',
  'metadata.goog',
  '169.254.169.254',
]);

const BLOCKED_HOST_SUFFIXES = [
  '.localhost',
  '.local',
  '.internal',
  '.localdomain',
  '.arpa',
];

function isBlockedIpv4(ip: string): boolean {
  const parts = ip.split('.').map((p) => Number(p));
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) {
    return true;
  }
  const [a, b] = parts;

  // 0.0.0.0/8 ("this" network)
  if (a === 0) return true;
  // 10.0.0.0/8 (RFC1918 private)
  if (a === 10) return true;
  // 100.64.0.0/10 (Carrier-grade NAT / shared address space)
  if (a === 100 && b >= 64 && b <= 127) return true;
  // 127.0.0.0/8 (loopback)
  if (a === 127) return true;
  // 169.254.0.0/16 (link-local + cloud IMDS 169.254.169.254)
  if (a === 169 && b === 254) return true;
  // 172.16.0.0/12 (RFC1918 private)
  if (a === 172 && b >= 16 && b <= 31) return true;
  // 192.168.0.0/16 (RFC1918 private)
  if (a === 192 && b === 168) return true;
  // 224.0.0.0+ (multicast & reserved)
  if (a >= 224) return true;

  return false;
}

function parseMappedIpv4(host: string): string | null {
  const lower = host.toLowerCase();
  if (!lower.startsWith('::ffff:')) return null;
  const tail = lower.slice('::ffff:'.length);
  if (net.isIPv4(tail)) return tail;
  const hexMatch = /^([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(tail);
  if (!hexMatch) return null;
  const hi = parseInt(hexMatch[1], 16);
  const lo = parseInt(hexMatch[2], 16);
  return `${(hi >> 8) & 0xff}.${hi & 0xff}.${(lo >> 8) & 0xff}.${lo & 0xff}`;
}

function isBlockedIpv6(rawIp: string): boolean {
  const zoneIdx = rawIp.indexOf('%');
  const ip = (zoneIdx >= 0 ? rawIp.slice(0, zoneIdx) : rawIp).toLowerCase();

  if (ip === '::' || ip === '::1' || /^0{0,4}(:0{0,4})*:0{0,3}[01]$/.test(ip)) {
    return true;
  }

  const mappedV4 = parseMappedIpv4(ip);
  if (mappedV4) {
    return isBlockedIpv4(mappedV4);
  }

  const firstHextet = ip.split(':')[0] || '0';
  if (/^[0-9a-f]{1,4}$/.test(firstHextet)) {
    const val = parseInt(firstHextet, 16);
    // fc00::/7 Unique Local Addresses (fc00..fdff)
    if ((val & 0xfe00) === 0xfc00) return true;
    // fe80::/10 Link-Local (fe80..febf)
    if ((val & 0xffc0) === 0xfe80) return true;
    // ff00::/8 Multicast
    if ((val & 0xff00) === 0xff00) return true;
  }

  return false;
}

/**
 * Validates an outbound connector URL against SSRF vectors before calling fetch().
 * Rejects non-HTTP(S) schemes, embedded credentials, localhost/internal suffixes,
 * loopback, RFC1918 private ranges, CGNAT, and cloud IMDS link-local addresses.
 */
export function validateExternalHttpUrl(rawUrl: string, options: UrlGuardOptions = {}): URL {
  if (!rawUrl || typeof rawUrl !== 'string') {
    throw new FatalError('Blocked empty external URL', 'ssrf_guard');
  }

  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    throw new FatalError(`Blocked invalid external URL: ${rawUrl}`, 'ssrf_guard');
  }

  const allowedProtocols = options.requireHttps ? ['https:'] : ['https:', 'http:'];
  if (!allowedProtocols.includes(parsed.protocol)) {
    throw new FatalError(`Blocked disallowed protocol "${parsed.protocol}" on external URL`, 'ssrf_guard');
  }

  if (parsed.username || parsed.password) {
    throw new FatalError('Blocked external URL containing embedded credentials', 'ssrf_guard');
  }

  const cleanHost = parsed.hostname.replace(/^\[|\]$/g, '').replace(/\.+$/, '').toLowerCase();
  if (!cleanHost) {
    throw new FatalError('Blocked external URL with empty hostname', 'ssrf_guard');
  }

  if (BLOCKED_EXACT_HOSTS.has(cleanHost) || BLOCKED_HOST_SUFFIXES.some((s) => cleanHost.endsWith(s))) {
    throw new FatalError(`Blocked internal/loopback hostname "${cleanHost}" (SSRF guard)`, 'ssrf_guard');
  }

  const ipVersion = net.isIP(cleanHost);
  if (ipVersion === 4 && isBlockedIpv4(cleanHost)) {
    throw new FatalError(`Blocked private/loopback/metadata IPv4 "${cleanHost}" (SSRF guard)`, 'ssrf_guard');
  }
  if (ipVersion === 6 && isBlockedIpv6(cleanHost)) {
    throw new FatalError(`Blocked private/loopback/link-local IPv6 "${cleanHost}" (SSRF guard)`, 'ssrf_guard');
  }

  return parsed;
}
