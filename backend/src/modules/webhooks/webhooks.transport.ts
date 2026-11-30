import { lookup as dnsLookup } from 'node:dns/promises';
import { request as httpRequest } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { BlockList, isIP, type LookupFunction } from 'node:net';

// SSRF policy: resolve once, reject if ANY resolved address is non-public, then connect to
// that exact validated address (DNS pinning) so a second, rebinding lookup cannot redirect
// the socket. Redirects are never followed and every attempt has a hard deadline.

const blocked = new BlockList();
for (const [net, prefix] of [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16],
  ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.0.2.0', 24], ['192.88.99.0', 24],
  ['192.168.0.0', 16], ['198.18.0.0', 15], ['198.51.100.0', 24], ['203.0.113.0', 24],
  ['224.0.0.0', 4], ['240.0.0.0', 4],
] as const) {
  blocked.addSubnet(net, prefix, 'ipv4');
}
// IPv4-mapped IPv6 (::ffff:0:0/96) is deliberately NOT listed: Node's BlockList matches IPv4
// addresses against that rule, which would block every IPv4 destination. Mapped addresses are
// already evaluated against the IPv4 rules above (e.g. ::ffff:10.0.0.1 matches 10.0.0.0/8).
for (const [net, prefix] of [
  ['::', 96], ['64:ff9b::', 96], ['64:ff9b:1::', 48], ['100::', 64],
  ['2001::', 23], ['2001:db8::', 32], ['2002::', 16], ['fc00::', 7], ['fe80::', 10],
  ['fec0::', 10], ['ff00::', 8],
] as const) {
  blocked.addSubnet(net, prefix, 'ipv6');
}

const loopback = new BlockList();
loopback.addSubnet('127.0.0.0', 8, 'ipv4');
loopback.addAddress('::1', 'ipv6');

export interface DestinationPolicy {
  allowLoopback: boolean;
}

export class DestinationError extends Error {
  constructor(public readonly code: 'invalid_destination' | 'blocked_destination' | 'dns_error') {
    super(code);
    this.name = 'DestinationError';
  }
}

function familyOf(address: string): 'ipv4' | 'ipv6' {
  return isIP(address) === 6 ? 'ipv6' : 'ipv4';
}

export function isAllowedAddress(address: string, policy: DestinationPolicy): boolean {
  const family = familyOf(address);
  if (isIP(address) === 0) {
    return false;
  }
  if (policy.allowLoopback && loopback.check(address, family)) {
    return true;
  }
  return !blocked.check(address, family);
}

function stripBrackets(hostname: string): string {
  return hostname.startsWith('[') && hostname.endsWith(']') ? hostname.slice(1, -1) : hostname;
}

// Static URL checks used at registration and again before every attempt.
export function parseWebhookUrl(raw: string, policy: DestinationPolicy): URL {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new DestinationError('invalid_destination');
  }
  const host = stripBrackets(url.hostname).toLowerCase();
  const httpAllowed = policy.allowLoopback;
  if (
    (url.protocol !== 'https:' && !(url.protocol === 'http:' && httpAllowed)) ||
    url.username || url.password || url.hash || !host || url.port === '0' ||
    raw !== raw.trim() || raw.length > 2048
  ) {
    throw new DestinationError('invalid_destination');
  }
  if (host === 'localhost' || host.endsWith('.localhost')) {
    if (!policy.allowLoopback) throw new DestinationError('blocked_destination');
  } else if (isIP(host) !== 0 && !isAllowedAddress(host, policy)) {
    throw new DestinationError('blocked_destination');
  }
  return url;
}

export interface PinnedAddress {
  address: string;
  family: 4 | 6;
}

export async function resolvePinnedAddress(url: URL, policy: DestinationPolicy): Promise<PinnedAddress> {
  const host = stripBrackets(url.hostname);
  let addresses: { address: string; family: number }[];
  try {
    addresses = isIP(host) !== 0
      ? [{ address: host, family: isIP(host) }]
      : await dnsLookup(host, { all: true, verbatim: true });
  } catch {
    throw new DestinationError('dns_error');
  }
  if (addresses.length === 0) {
    throw new DestinationError('dns_error');
  }
  if (addresses.some((entry) => !isAllowedAddress(entry.address, policy))) {
    throw new DestinationError('blocked_destination');
  }
  // http:// is only permitted for loopback development targets.
  const first = addresses[0]!;
  if (url.protocol === 'http:' && !loopback.check(first.address, familyOf(first.address))) {
    throw new DestinationError('blocked_destination');
  }
  return { address: first.address, family: first.family === 6 ? 6 : 4 };
}

export interface PostResult {
  status: number;
  retryAfterSeconds: number | null;
}

const MAX_RESPONSE_BYTES = 4096;

export function postToPinnedAddress(params: {
  url: URL;
  pinned: PinnedAddress;
  headers: Record<string, string>;
  body: string;
  timeoutMs: number;
}): Promise<PostResult> {
  const { url, pinned, body } = params;
  const pinnedLookup = ((_hostname, options, callback) => {
    if (options.all) {
      callback(null, [{ address: pinned.address, family: pinned.family }]);
    } else {
      callback(null, pinned.address, pinned.family);
    }
  }) as LookupFunction;
  const host = stripBrackets(url.hostname);
  const requestFn = url.protocol === 'https:' ? httpsRequest : httpRequest;

  return new Promise<PostResult>((resolve, reject) => {
    let settled = false;
    const finish = (error: Error | null, result?: PostResult) => {
      if (settled) return;
      settled = true;
      clearTimeout(deadline);
      if (error) reject(error);
      else resolve(result!);
    };

    const req = requestFn({
      protocol: url.protocol,
      hostname: host,
      port: url.port || undefined,
      path: `${url.pathname}${url.search}`,
      method: 'POST',
      lookup: pinnedLookup,
      // TLS still validates the certificate against the original hostname.
      ...(isIP(host) === 0 ? { servername: host } : {}),
      agent: false,
      headers: {
        ...params.headers,
        'content-type': 'application/json',
        'content-length': String(Buffer.byteLength(body)),
      },
    }, (res) => {
      let received = 0;
      res.on('data', (chunk: Buffer) => {
        received += chunk.length;
        if (received > MAX_RESPONSE_BYTES) res.destroy();
      });
      res.on('error', () => undefined);
      const retryAfter = Number(res.headers['retry-after']);
      finish(null, {
        status: res.statusCode ?? 0,
        retryAfterSeconds: Number.isFinite(retryAfter) && retryAfter >= 0 ? retryAfter : null,
      });
      res.resume();
    });

    // One hard deadline covers connect, TLS, request write, and response headers.
    const deadline = setTimeout(() => {
      req.destroy(new Error('timeout'));
    }, params.timeoutMs);

    req.on('error', (error) => finish(error.message === 'timeout' ? new Error('timeout') : error));
    req.end(body);
  });
}
