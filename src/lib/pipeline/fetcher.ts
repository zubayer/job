/**
 * SafeFetcher — server-side HTTP retrieval with SSRF controls (OWASP):
 *  - only http(s), standard ports, no credentials in URL
 *  - every DNS answer validated; the socket is bound to the validated address via
 *    the `lookup` hook (no DNS rebinding between check and connect)
 *  - every redirect re-validated; no https→http downgrade; redirect cap
 *  - timeouts, decompressed size cap, content-type allow-list
 *  - robots.txt respected for the configured user agent
 */
import http from "node:http";
import https from "node:https";
import dns from "node:dns";
import zlib from "node:zlib";
import type { LookupFunction } from "node:net";
import { isBlockedAddress, isBlockedHostname } from "../core/ssrf";
import { parseSubmittedUrl, UrlValidationError } from "../core/url";
import { serverConfig } from "../config";

export type FetchErrorCode =
  | "invalid_url" | "blocked_address" | "dns_failure" | "timeout" | "too_large" | "bad_content_type"
  | "http_error" | "too_many_redirects" | "network_error" | "robots_disallowed" | "insecure_redirect";

export class FetchError extends Error {
  constructor(public code: FetchErrorCode, message: string, public status?: number, public url?: string) {
    super(message);
  }
  /** Temporary conditions never mean a job is closed. */
  get transient(): boolean {
    return this.code === "timeout" || this.code === "network_error" || this.code === "dns_failure" ||
      (this.code === "http_error" && (this.status === 429 || this.status === 403 || (this.status ?? 0) >= 500));
  }
}

export interface FetchResult {
  url: string;
  status: number;
  contentType: string;
  body: string;
  redirects: string[];
  etag?: string;
  lastModified?: string;
}

export type AcceptKind = "html" | "json" | "text";

const ACCEPT_TYPES: Record<AcceptKind, RegExp> = {
  html: /^(text\/html|application\/xhtml\+xml|text\/plain)/i,
  json: /^(application\/(ld\+)?json|text\/json|text\/plain)/i,
  text: /^text\//i,
};

export interface FetchOptions {
  accept?: AcceptKind;
  timeoutMs?: number;
  maxBytes?: number;
  maxRedirects?: number;
  method?: "GET" | "POST";
  body?: string;
  headers?: Record<string, string>;
  skipRobots?: boolean;
}

export interface JobFetcher {
  fetch(url: string, opts?: FetchOptions): Promise<FetchResult>;
}

/** DNS lookup that refuses any non-public answer. Bound into the request, so it governs the real connection. */
export const safeLookup: LookupFunction = (hostname, options, callback) => {
  if (isBlockedHostname(hostname)) {
    callback(new FetchError("blocked_address", `Refusing to connect to ${hostname}`) as NodeJS.ErrnoException, "", 4);
    return;
  }
  dns.lookup(hostname, { all: true, verbatim: true }, (err, addresses) => {
    if (err) return callback(err, "", 4);
    const list = (addresses as dns.LookupAddress[]) ?? [];
    if (!list.length) return callback(new FetchError("dns_failure", `No address for ${hostname}`) as NodeJS.ErrnoException, "", 4);
    // Reject the host if ANY answer is non-public (prevents mixed-answer tricks).
    const bad = list.find((a) => isBlockedAddress(a.address));
    if (bad) return callback(new FetchError("blocked_address", `${hostname} resolves to a non-public address`) as NodeJS.ErrnoException, "", 4);
    const wantAll = typeof options === "object" && (options as dns.LookupOptions).all;
    if (wantAll) return (callback as unknown as (e: null, a: dns.LookupAddress[]) => void)(null, list);
    callback(null, list[0].address, list[0].family);
  });
};

function validateTarget(raw: string): URL {
  let url: URL;
  try {
    url = parseSubmittedUrl(raw);
  } catch (e) {
    throw new FetchError("invalid_url", e instanceof UrlValidationError ? e.message : "Invalid URL", undefined, raw);
  }
  if (isBlockedHostname(url.hostname)) throw new FetchError("blocked_address", "That address is not allowed.", undefined, raw);
  return url;
}

function requestOnce(url: URL, opts: Required<Pick<FetchOptions, "timeoutMs" | "maxBytes">> & FetchOptions, userAgent: string) {
  return new Promise<{ status: number; headers: http.IncomingHttpHeaders; body: Buffer }>((resolve, reject) => {
    const mod = url.protocol === "https:" ? https : http;
    const req = mod.request(url, {
      method: opts.method ?? "GET",
      lookup: safeLookup,
      agent: false,
      headers: {
        "user-agent": userAgent,
        accept: opts.accept === "json" ? "application/json, application/ld+json;q=0.9, */*;q=0.1" : "text/html, application/xhtml+xml;q=0.9, */*;q=0.1",
        "accept-encoding": "gzip, deflate, br",
        "accept-language": "en-US,en;q=0.8,*;q=0.5",
        ...(opts.body ? { "content-type": "application/json" } : {}),
        ...opts.headers,
      },
      timeout: opts.timeoutMs,
    }, (res) => {
      const status = res.statusCode ?? 0;
      if (status >= 300 && status < 400) { res.resume(); resolve({ status, headers: res.headers, body: Buffer.alloc(0) }); return; }
      const declared = Number(res.headers["content-length"] ?? 0);
      if (declared && declared > opts.maxBytes) { res.destroy(); reject(new FetchError("too_large", "Response too large", status, url.toString())); return; }
      const enc = String(res.headers["content-encoding"] ?? "").toLowerCase();
      const stream = enc === "gzip" || enc === "x-gzip" ? res.pipe(zlib.createGunzip())
        : enc === "deflate" ? res.pipe(zlib.createInflate())
        : enc === "br" ? res.pipe(zlib.createBrotliDecompress())
        : res;
      const chunks: Buffer[] = [];
      let size = 0;
      stream.on("data", (c: Buffer) => {
        size += c.length;
        if (size > opts.maxBytes) { res.destroy(); stream.destroy(); reject(new FetchError("too_large", "Response too large", status, url.toString())); return; }
        chunks.push(c);
      });
      stream.on("end", () => resolve({ status, headers: res.headers, body: Buffer.concat(chunks) }));
      stream.on("error", (e) => reject(new FetchError("network_error", e.message, status, url.toString())));
    });
    req.on("timeout", () => req.destroy(new FetchError("timeout", "The site took too long to respond.", undefined, url.toString())));
    req.on("error", (e) => reject(e instanceof FetchError ? e : new FetchError("network_error", e.message, undefined, url.toString())));
    if (opts.body) req.write(opts.body);
    req.end();
  });
}

function decode(body: Buffer, contentType: string): string {
  const cs = /charset=([^;]+)/i.exec(contentType)?.[1]?.trim().toLowerCase();
  try { return new TextDecoder(cs && cs !== "utf8" ? cs : "utf-8").decode(body); } catch { return new TextDecoder("utf-8").decode(body); }
}

// ---------------------------------------------------------------------------
// robots.txt (per-process cache)
// ---------------------------------------------------------------------------
const robotsCache = new Map<string, { rules: { allow: boolean; path: string }[]; at: number }>();

export function parseRobots(txt: string, agentToken: string): { allow: boolean; path: string }[] {
  const groups: { agents: string[]; rules: { allow: boolean; path: string }[] }[] = [];
  let current: { agents: string[]; rules: { allow: boolean; path: string }[] } | null = null;
  let lastWasAgent = false;
  for (const rawLine of txt.split(/\r?\n/)) {
    const line = rawLine.replace(/#.*/, "").trim();
    const m = line.match(/^([A-Za-z-]+)\s*:\s*(.*)$/);
    if (!m) continue;
    const key = m[1].toLowerCase(), val = m[2].trim();
    if (key === "user-agent") {
      if (!current || !lastWasAgent) { current = { agents: [], rules: [] }; groups.push(current); }
      current.agents.push(val.toLowerCase());
      lastWasAgent = true;
    } else {
      lastWasAgent = false;
      if (!current) continue;
      if (key === "disallow" && val) current.rules.push({ allow: false, path: val });
      if (key === "allow" && val) current.rules.push({ allow: true, path: val });
    }
  }
  const token = agentToken.toLowerCase();
  const specific = groups.filter((g) => g.agents.some((a) => a !== "*" && token.includes(a)));
  const chosen = specific.length ? specific : groups.filter((g) => g.agents.includes("*"));
  return chosen.flatMap((g) => g.rules);
}

export function robotsAllows(rules: { allow: boolean; path: string }[], pathAndQuery: string): boolean {
  let best: { allow: boolean; len: number } | null = null;
  for (const r of rules) {
    const pattern = "^" + r.path.replace(/[.+?^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*").replace(/\\\$$/, "$");
    if (new RegExp(pattern).test(pathAndQuery)) {
      const len = r.path.length;
      if (!best || len > best.len || (len === best.len && r.allow)) best = { allow: r.allow, len };
    }
  }
  return best ? best.allow : true;
}

export class SafeFetcher implements JobFetcher {
  constructor(private cfg = serverConfig().fetch) {}

  private async checkRobots(url: URL): Promise<void> {
    if (!this.cfg.respectRobots) return;
    const origin = url.origin;
    let entry = robotsCache.get(origin);
    if (!entry || Date.now() - entry.at > 6 * 3600_000) {
      let rules: { allow: boolean; path: string }[] = [];
      try {
        const res = await this.fetch(`${origin}/robots.txt`, { accept: "text", skipRobots: true, maxBytes: 500_000, timeoutMs: 8000 });
        if (res.status === 200) rules = parseRobots(res.body, this.cfg.userAgent.split("/")[0]);
      } catch {
        rules = []; // unreachable robots.txt → no restrictions known
      }
      entry = { rules, at: Date.now() };
      robotsCache.set(origin, entry);
    }
    if (!robotsAllows(entry.rules, url.pathname + url.search))
      throw new FetchError("robots_disallowed", "The site's robots.txt does not permit automated access to this page.", undefined, url.toString());
  }

  async fetch(rawUrl: string, opts: FetchOptions = {}): Promise<FetchResult> {
    let url = validateTarget(rawUrl);
    const redirects: string[] = [];
    const maxRedirects = opts.maxRedirects ?? 5;
    const o = { ...opts, timeoutMs: opts.timeoutMs ?? this.cfg.timeoutMs, maxBytes: opts.maxBytes ?? this.cfg.maxBytes };
    for (let hop = 0; ; hop++) {
      if (!opts.skipRobots) await this.checkRobots(url);
      const res = await requestOnce(url, o, this.cfg.userAgent);
      if (res.status >= 300 && res.status < 400 && res.headers.location) {
        if (hop >= maxRedirects) throw new FetchError("too_many_redirects", "Too many redirects.", res.status, url.toString());
        const next = new URL(String(res.headers.location), url);
        if (url.protocol === "https:" && next.protocol === "http:") throw new FetchError("insecure_redirect", "Refusing to follow a redirect from HTTPS to HTTP.", res.status, next.toString());
        redirects.push(url.toString());
        url = validateTarget(next.toString());
        continue;
      }
      const contentType = String(res.headers["content-type"] ?? "text/html");
      if (res.status >= 400) {
        throw new FetchError("http_error", `The site responded with HTTP ${res.status}.`, res.status, url.toString());
      }
      if (!ACCEPT_TYPES[opts.accept ?? "html"].test(contentType)) {
        throw new FetchError("bad_content_type", `Unsupported content type: ${contentType.split(";")[0]}`, res.status, url.toString());
      }
      return {
        url: url.toString(), status: res.status, contentType, body: decode(res.body, contentType), redirects,
        etag: res.headers.etag as string | undefined, lastModified: res.headers["last-modified"] as string | undefined,
      };
    }
  }
}

/** Optional rendering adapter for JS-heavy pages. The service must enforce egress controls itself. */
export async function renderWithService(url: string): Promise<string | null> {
  const { renderer } = serverConfig();
  if (!renderer.url) return null;
  validateTarget(url);
  const res = await fetch(renderer.url, {
    method: "POST",
    headers: { "content-type": "application/json", ...(renderer.token ? { authorization: `Bearer ${renderer.token}` } : {}) },
    body: JSON.stringify({ url }),
    signal: AbortSignal.timeout(45000),
  });
  if (!res.ok) return null;
  const html = await res.text();
  return html.length > 5_000_000 ? html.slice(0, 5_000_000) : html;
}
