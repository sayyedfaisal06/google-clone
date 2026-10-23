import { lookup } from 'node:dns';
import http from 'node:http';
import type { IncomingMessage } from 'node:http';
import https from 'node:https';
import { BlockList, isIP } from 'node:net';
import type { LookupFunction } from 'node:net';

/** A web page's title and icon (as a `data:` URL), for a link's card; null where it has none. */
export interface PagePreview {
  title: string | null;
  icon: string | null;
}

/** An address the server mustn't visit: this machine, a private network or another special one. */
export class BlockedAddressError extends Error {
  constructor(host: string) {
    super(`${host} is not a public address`);
    this.name = 'BlockedAddressError';
  }
}

/** Networks that aren't the public internet (IANA's special-purpose registries). */
const BLOCKED = new BlockList();
for (const [network, prefix] of [
  ['0.0.0.0', 8],
  ['10.0.0.0', 8],
  ['100.64.0.0', 10],
  ['127.0.0.0', 8],
  // Link-local, including cloud metadata services (169.254.169.254).
  ['169.254.0.0', 16],
  ['172.16.0.0', 12],
  ['192.0.0.0', 24],
  ['192.0.2.0', 24],
  ['192.88.99.0', 24],
  ['192.168.0.0', 16],
  ['198.18.0.0', 15],
  ['198.51.100.0', 24],
  ['203.0.113.0', 24],
  ['224.0.0.0', 4],
  ['240.0.0.0', 4],
] as const) {
  BLOCKED.addSubnet(network, prefix, 'ipv4');
}
for (const [network, prefix] of [
  // Unspecified and loopback.
  ['::', 127],
  // IPv4 inside IPv6 (NAT64, 6to4, Teredo), which could reach the networks above. (BlockList checks
  // IPv4-mapped addresses, ::ffff:127.0.0.1, against the IPv4 rules itself.)
  ['64:ff9b::', 96],
  ['64:ff9b:1::', 48],
  ['2002::', 16],
  ['2001::', 23],
  ['100::', 64],
  ['2001:db8::', 32],
  ['fc00::', 7],
  ['fe80::', 10],
  ['ff00::', 8],
] as const) {
  BLOCKED.addSubnet(network, prefix, 'ipv6');
}

/** Whether an IP address is on the public internet. */
export function isPublicAddress(address: string): boolean {
  const family = isIP(address);
  return family !== 0 && !BLOCKED.check(address, family === 6 ? 'ipv6' : 'ipv4');
}

/**
 * A web address the server may read for a preview: http(s) on the usual port, without a user name
 * or password. Null for anything else.
 */
export function previewUrl(text: string): URL | null {
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    return null;
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
  return url.username || url.password || url.port !== '' ? null : url;
}

/**
 * Looks up a host as dns.lookup does, refusing it if any of its addresses isn't public. The request
 * then connects to an address checked here, so the name can't be made to point elsewhere between
 * the check and the connection.
 */
const publicLookup: LookupFunction = (hostname, options, callback) => {
  lookup(hostname, { ...options, all: true }, (error, addresses) => {
    if (error) {
      callback(error, '', 0);
      return;
    }
    const [first] = addresses;
    if (!first || addresses.some(({ address }) => !isPublicAddress(address))) {
      callback(new BlockedAddressError(hostname), '', 0);
      return;
    }
    if (options.all) callback(null, addresses);
    else callback(null, first.address, first.family);
  });
};

const TIMEOUT_MS = 5_000;
const MAX_REDIRECTS = 3;
const USER_AGENT = 'Mozilla/5.0 (compatible; spreedsheet-ai link preview)';
/** Most of a page read for its title (it's in the head), and the biggest icon kept. */
const PAGE_LIMIT = 512 * 1024;
const ICON_LIMIT = 64 * 1024;

interface Fetched {
  /** Where it was found, after redirects. */
  url: URL;
  type: string;
  body: Buffer;
}

/**
 * GETs a public web address, following a few redirects (each checked the same way) and reading at
 * most `limit` bytes of the body. Null when it isn't there (an error status, a failed request);
 * throws BlockedAddressError.
 */
async function fetchPublic(
  url: URL,
  accept: string,
  limit: number,
  redirects = MAX_REDIRECTS,
): Promise<Fetched | null> {
  const response = await get(url, accept).catch((error: unknown) => {
    if (error instanceof BlockedAddressError) throw error;
    return null;
  });
  if (!response) return null;
  const status = response.statusCode ?? 0;
  const { location } = response.headers;
  if (status >= 300 && status < 400 && location) {
    response.resume();
    const next = redirects > 0 ? previewUrl(new URL(location, url).href) : null;
    return next ? fetchPublic(next, accept, limit, redirects - 1) : null;
  }
  if (status !== 200) {
    response.resume();
    return null;
  }
  const body = await readBody(response, limit).catch(() => null);
  return body && { url, type: response.headers['content-type'] ?? '', body };
}

function get(url: URL, accept: string): Promise<IncomingMessage> {
  // A literal IP address isn't looked up, so it's checked here.
  const host = url.hostname.replace(/^\[|\]$/g, '');
  if (isIP(host) && !isPublicAddress(host)) return Promise.reject(new BlockedAddressError(host));
  const client = url.protocol === 'https:' ? https : http;
  return new Promise((resolve, reject) => {
    client
      .get(
        url,
        {
          headers: { 'user-agent': USER_AGENT, accept, 'accept-language': 'en' },
          lookup: publicLookup,
          agent: false,
          signal: AbortSignal.timeout(TIMEOUT_MS),
        },
        resolve,
      )
      .on('error', reject);
  });
}

/** A response's body, cut off at `limit` bytes. */
function readBody(response: IncomingMessage, limit: number): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    response.on('data', (chunk: Buffer) => {
      chunks.push(chunk);
      size += chunk.length;
      if (size < limit) return;
      response.destroy();
      resolve(Buffer.concat(chunks).subarray(0, limit));
    });
    response.on('end', () => resolve(Buffer.concat(chunks)));
    response.on('error', reject);
  });
}

/** Text in a page in its own character set (from its Content-Type or `<meta charset>`). */
function decodeHtml(body: Buffer, type: string): string {
  const head = body.subarray(0, 1024).toString('latin1');
  const charset =
    /charset=["']?([\w-]+)/i.exec(type)?.[1] ??
    /<meta[^>]+charset=["']?([\w-]+)/i.exec(head)?.[1] ??
    'utf-8';
  try {
    return new TextDecoder(charset).decode(body);
  } catch {
    return new TextDecoder().decode(body);
  }
}

const ENTITIES: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
};

/** Text with HTML's character references (`&amp;`, `&#39;`, `&#x2014;`) replaced. */
function decodeEntities(text: string): string {
  return text.replace(/&(#x[\da-f]+|#\d+|\w+);/gi, (entity, name: string) => {
    if (!name.startsWith('#')) return ENTITIES[name.toLowerCase()] ?? entity;
    const code = /^#x/i.test(name) ? parseInt(name.slice(2), 16) : Number(name.slice(1));
    return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : entity;
  });
}

/** A tag's attributes, by lower-case name. */
function attributesOf(text: string): Record<string, string> {
  const attributes: Record<string, string> = {};
  for (const [, name = '', double, single, bare] of text.matchAll(
    /([\w:-]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))/g,
  )) {
    attributes[name.toLowerCase()] = decodeEntities(double ?? single ?? bare ?? '');
  }
  return attributes;
}

/**
 * What a page says about itself: its title (`og:title`, else `<title>`) and where its icon is
 * (`<link rel="icon">`, else an Apple touch icon, else `/favicon.ico`).
 */
export function readPage(html: string, url: URL): { title: string | null; icon: URL } {
  let title: string | null = null;
  let icon: URL | null = null;
  let iconRank = 0;
  for (const [, tag = '', text = ''] of html.matchAll(/<(meta|link)\b([^>]*)>/gi)) {
    const attributes = attributesOf(text);
    if (tag.toLowerCase() === 'meta') {
      const name = (attributes.property ?? attributes.name ?? '').toLowerCase();
      if (name === 'og:title' && attributes.content) title ??= attributes.content;
      continue;
    }
    const rel = (attributes.rel ?? '').toLowerCase().split(/\s+/);
    const rank = rel.includes('icon') ? 2 : rel.includes('apple-touch-icon') ? 1 : 0;
    if (rank <= iconRank || !attributes.href) continue;
    try {
      icon = new URL(attributes.href, url);
      iconRank = rank;
    } catch {
      // Not an address: look for another.
    }
  }
  title ??= decodeEntities(/<title\b[^>]*>([\s\S]*?)<\/title>/i.exec(html)?.[1] ?? '');
  const shown = title.replace(/\s+/g, ' ').trim().slice(0, 200);
  return { title: shown || null, icon: icon ?? new URL('/favicon.ico', url) };
}

/** An icon as a `data:` URL, if it's an image small enough. */
async function iconData(url: URL): Promise<string | null> {
  const checked = previewUrl(url.href);
  const icon = checked && (await fetchPublic(checked, 'image/*', ICON_LIMIT).catch(() => null));
  const type = icon?.type.split(';')[0]?.trim().toLowerCase() ?? '';
  if (!icon || !type.startsWith('image/') || icon.body.length === 0) return null;
  return icon.body.length < ICON_LIMIT
    ? `data:${type};base64,${icon.body.toString('base64')}`
    : null;
}

async function readPreview(url: URL): Promise<PagePreview> {
  const page = await fetchPublic(url, 'text/html,application/xhtml+xml', PAGE_LIMIT);
  if (!page || !/^(text\/html|application\/xhtml\+xml)/i.test(page.type)) {
    return { title: null, icon: null };
  }
  const { title, icon } = readPage(decodeHtml(page.body, page.type), page.url);
  return { title, icon: await iconData(icon) };
}

/** How long previews are kept, and how many. */
const CACHE_MS = 60 * 60 * 1000;
const CACHE_SIZE = 500;
const cache = new Map<string, { at: number; preview: Promise<PagePreview> }>();

/**
 * A web page's title and icon, read from the page (as Sheets shows them in a link's card). Only
 * public addresses are visited: one on this machine or a private network (directly, by its name or
 * by a redirect) throws BlockedAddressError. Previews are kept for an hour.
 */
export function pagePreview(url: URL): Promise<PagePreview> {
  const key = url.href;
  const cached = cache.get(key);
  if (cached && Date.now() - cached.at < CACHE_MS) return cached.preview;
  const preview = readPreview(url);
  cache.delete(key);
  cache.set(key, { at: Date.now(), preview });
  if (cache.size > CACHE_SIZE) cache.delete(cache.keys().next().value as string);
  preview.catch(() => cache.delete(key));
  return preview;
}
