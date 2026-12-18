import dns from "node:dns/promises";
import net from "node:net";

/**
 * Fetches a public web page and returns readable text, with the protections a
 * server-side fetcher needs when the URL comes from a model or a user:
 * http(s) only, no private or link-local addresses (checked after DNS
 * resolution and again on every redirect hop), bounded size and time, and
 * no execution of anything in the page.
 */

export type FetchedPage = {
  url: string;
  finalUrl: string;
  status: number;
  contentType: string;
  title: string | null;
  text: string;
  truncated: boolean;
};

export class FetchError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "FetchError";
  }
}

const MAX_BYTES = 2_000_000;
const MAX_REDIRECTS = 4;
const USER_AGENT = "Mozilla/5.0 (compatible; Dossier/1.0; +https://github.com/swethareddyganta/dossier)";

export async function fetchPageText(rawUrl: string, options: { maxChars?: number; timeoutMs?: number; signal?: AbortSignal } = {}): Promise<FetchedPage> {
  const maxChars = options.maxChars ?? 12_000;
  const timeoutMs = options.timeoutMs ?? 15_000;
  let current = validateUrl(rawUrl);

  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    await assertPublicHost(current.hostname);
    const signal = options.signal ? AbortSignal.any([options.signal, AbortSignal.timeout(timeoutMs)]) : AbortSignal.timeout(timeoutMs);
    const res = await fetch(current, {
      redirect: "manual",
      signal,
      headers: {
        "User-Agent": USER_AGENT,
        Accept: "text/html,application/xhtml+xml,text/plain;q=0.9,*/*;q=0.5",
        "Accept-Language": "en",
      },
    });

    if (res.status >= 300 && res.status < 400) {
      const location = res.headers.get("location");
      if (!location) throw new FetchError(`Redirect without a location from ${current.hostname}`);
      current = validateUrl(new URL(location, current).toString());
      continue;
    }

    const contentType = (res.headers.get("content-type") ?? "").toLowerCase();
    if (!res.ok) {
      throw new FetchError(`HTTP ${res.status} from ${current.hostname}`);
    }
    if (!/text\/html|application\/xhtml|text\/plain|application\/json|text\/markdown|text\/xml|application\/xml/.test(contentType)) {
      throw new FetchError(`Unsupported content type ${contentType.split(";")[0] || "unknown"} (PDFs and binaries are not read)`);
    }

    const raw = await readLimited(res, MAX_BYTES);
    const isHtml = /html|xml/.test(contentType);
    const title = isHtml ? extractTitle(raw) : null;
    const text = isHtml ? htmlToText(raw) : raw.replace(/\s+\n/g, "\n").trim();
    const truncated = text.length > maxChars;
    return {
      url: rawUrl,
      finalUrl: current.toString(),
      status: res.status,
      contentType,
      title,
      text: truncated ? `${text.slice(0, maxChars)}\n[truncated: ${text.length - maxChars} more characters]` : text,
      truncated,
    };
  }
  throw new FetchError("Too many redirects");
}

function validateUrl(raw: string): URL {
  let url: URL;
  try {
    url = new URL(raw.trim());
  } catch {
    throw new FetchError("Not a valid URL");
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") throw new FetchError("Only http and https URLs can be fetched");
  if (url.username || url.password) throw new FetchError("URLs with credentials are not fetched");
  url.hash = "";
  return url;
}

async function assertPublicHost(hostname: string): Promise<void> {
  const host = hostname.replace(/^\[|\]$/g, "").toLowerCase();
  if (host === "localhost" || host.endsWith(".localhost") || host.endsWith(".local") || host.endsWith(".internal")) {
    throw new FetchError("Local hosts are not fetched");
  }
  const addresses: string[] = [];
  if (net.isIP(host)) {
    addresses.push(host);
  } else {
    try {
      const records = await dns.lookup(host, { all: true, verbatim: true });
      addresses.push(...records.map((r) => r.address));
    } catch {
      throw new FetchError(`Could not resolve ${host}`);
    }
  }
  if (addresses.length === 0) throw new FetchError(`Could not resolve ${host}`);
  for (const address of addresses) {
    if (isPrivateAddress(address)) throw new FetchError("Addresses inside private networks are not fetched");
  }
}

/** RFC 1918, loopback, link-local, CGNAT, unspecified, multicast, and their IPv6 counterparts (including v4-mapped). */
export function isPrivateAddress(address: string): boolean {
  const v4 = address.includes(".") ? address.replace(/^::ffff:/i, "") : null;
  if (v4 && net.isIPv4(v4)) {
    const [a, b] = v4.split(".").map(Number);
    return (
      a === 0 ||
      a === 10 ||
      a === 127 ||
      (a === 100 && b >= 64 && b <= 127) ||
      (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) ||
      (a === 192 && b === 0) ||
      (a === 198 && (b === 18 || b === 19)) ||
      a >= 224
    );
  }
  const v6 = address.toLowerCase();
  return (
    v6 === "::" ||
    v6 === "::1" ||
    v6.startsWith("fc") ||
    v6.startsWith("fd") ||
    v6.startsWith("fe8") ||
    v6.startsWith("fe9") ||
    v6.startsWith("fea") ||
    v6.startsWith("feb") ||
    v6.startsWith("ff")
  );
}

async function readLimited(res: Response, limit: number): Promise<string> {
  if (!res.body) return "";
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > limit) {
      chunks.push(value.subarray(0, Math.max(0, value.byteLength - (total - limit))));
      await reader.cancel();
      break;
    }
    chunks.push(value);
  }
  return new TextDecoder("utf-8", { fatal: false }).decode(concat(chunks));
}

function concat(chunks: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(chunks.reduce((n, c) => n + c.byteLength, 0));
  let offset = 0;
  for (const c of chunks) {
    out.set(c, offset);
    offset += c.byteLength;
  }
  return out;
}

function extractTitle(html: string): string | null {
  const m = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  return m ? decodeEntities(m[1]).replace(/\s+/g, " ").trim().slice(0, 300) || null : null;
}

/** Tag stripping tuned for reading, not parsing: drops scripts, styles and chrome, keeps block structure as line breaks. */
export function htmlToText(html: string): string {
  let s = html
    .replace(/<!--[\s\S]*?-->/g, " ")
    .replace(/<(script|style|noscript|svg|canvas|template|iframe)\b[\s\S]*?<\/\1>/gi, " ")
    .replace(/<(nav|footer|header|aside|form)\b[\s\S]*?<\/\1>/gi, " ");
  s = s.replace(/<br\s*\/?>/gi, "\n").replace(/<\/(p|div|section|article|li|tr|h[1-6]|blockquote|pre|td|th|dt|dd|figcaption)>/gi, "\n");
  s = s.replace(/<(h[1-6])\b[^>]*>/gi, "\n## ").replace(/<li\b[^>]*>/gi, "\n- ");
  s = s.replace(/<[^>]+>/g, " ");
  s = decodeEntities(s);
  return s
    .replace(/[ \t ]+/g, " ")
    .replace(/ *\n */g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

function decodeEntities(s: string): string {
  return s
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&#(\d+);/g, (_, n: string) => safeChar(Number(n)))
    .replace(/&#x([0-9a-f]+);/gi, (_, h: string) => safeChar(parseInt(h, 16)));
}

function safeChar(code: number): string {
  return Number.isFinite(code) && code > 31 && code < 0x110000 ? String.fromCodePoint(code) : " ";
}
