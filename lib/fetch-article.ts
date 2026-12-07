import "server-only";
import { lookup } from "node:dns/promises";
import { BlockList, isIP } from "node:net";
import { parseHTML } from "linkedom";
import { Readability } from "@mozilla/readability";

/** Error whose message is safe to show the user, with the HTTP status to return. */
export class UserFacingError extends Error {
  constructor(message: string, public status = 400) {
    super(message);
  }
}

const FETCH_TIMEOUT_MS = 10_000;
const MAX_BYTES = 2 * 1024 * 1024; // 2 MB of HTML is plenty for an article
const MAX_REDIRECTS = 3;

// Addresses the server must never be tricked into calling (SSRF guard).
const blocked = new BlockList();
for (const [net, prefix] of [
  ["0.0.0.0", 8], // "this" network
  ["10.0.0.0", 8], // private
  ["100.64.0.0", 10], // carrier-grade NAT
  ["127.0.0.0", 8], // loopback
  ["169.254.0.0", 16], // link-local, incl. cloud metadata 169.254.169.254
  ["172.16.0.0", 12], // private
  ["192.0.0.0", 24], // IETF protocol assignments
  ["192.168.0.0", 16], // private
  ["198.18.0.0", 15], // benchmarking
  ["224.0.0.0", 4], // multicast
  ["240.0.0.0", 4], // reserved
] as const) {
  blocked.addSubnet(net, prefix, "ipv4");
}
for (const [net, prefix] of [
  ["::", 128], // unspecified
  ["::1", 128], // loopback
  ["fc00::", 7], // unique local
  ["fe80::", 10], // link-local
  ["ff00::", 8], // multicast
] as const) {
  blocked.addSubnet(net, prefix, "ipv6");
}

function isBlockedAddress(address: string): boolean {
  const family = isIP(address);
  if (family === 4) return blocked.check(address, "ipv4");
  if (family === 6) {
    // IPv4-mapped IPv6 (::ffff:10.0.0.1) → check the embedded IPv4.
    const mapped = address.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/i);
    if (mapped) return blocked.check(mapped[1], "ipv4");
    return blocked.check(address, "ipv6");
  }
  return true;
}

/** Parse and vet a user-supplied URL. Throws UserFacingError if it is not allowed. */
export async function assertPublicUrl(raw: string): Promise<URL> {
  let url: URL;
  try {
    url = new URL(raw.trim());
  } catch {
    throw new UserFacingError("That doesn't look like a valid URL.");
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new UserFacingError("Only http and https URLs are supported.");
  }
  if (url.username || url.password) {
    throw new UserFacingError("URLs with credentials are not allowed.");
  }

  const host = url.hostname.replace(/^\[|\]$/g, ""); // strip IPv6 brackets
  let addresses: string[];
  try {
    addresses = isIP(host)
      ? [host]
      : (await lookup(host, { all: true })).map((a) => a.address);
  } catch {
    throw new UserFacingError(`Could not resolve host "${url.hostname}".`);
  }
  if (addresses.length === 0 || addresses.some(isBlockedAddress)) {
    throw new UserFacingError("That address is not allowed.");
  }
  return url;
}

/** Read a response body, aborting once it exceeds maxBytes. */
async function readCapped(res: Response, maxBytes: number): Promise<string> {
  if (!res.body) return "";
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel();
      throw new UserFacingError("The page is too large to summarize.", 413);
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks).toString("utf8");
}

export type Article = { url: string; title: string | null; text: string };

/** Fetch a public web page (following vetted redirects) and extract its readable text. */
export async function fetchArticle(rawUrl: string): Promise<Article> {
  let url = await assertPublicUrl(rawUrl);
  const signal = AbortSignal.timeout(FETCH_TIMEOUT_MS);

  let res: Response;
  for (let hop = 0; ; hop++) {
    try {
      res = await fetch(url, {
        redirect: "manual", // check every redirect target with the SSRF guard
        signal,
        headers: {
          "user-agent": "ArticleSummarizer/1.0 (+https://github.com/israelrider/article-summarizer)",
          accept: "text/html,application/xhtml+xml",
        },
      });
    } catch (err) {
      if (err instanceof Error && err.name === "TimeoutError") {
        throw new UserFacingError("The page took too long to respond.", 504);
      }
      throw new UserFacingError("Could not fetch the page.", 502);
    }

    const location = res.headers.get("location");
    if (res.status >= 300 && res.status < 400 && location) {
      if (hop >= MAX_REDIRECTS) throw new UserFacingError("Too many redirects.", 502);
      url = await assertPublicUrl(new URL(location, url).toString());
      continue;
    }
    break;
  }

  if (!res.ok) {
    throw new UserFacingError(`The page returned HTTP ${res.status}.`, 502);
  }
  const contentType = res.headers.get("content-type") ?? "";
  if (!/text\/html|application\/xhtml\+xml/i.test(contentType)) {
    throw new UserFacingError(
      `Only HTML pages are supported (got "${contentType.split(";")[0] || "unknown"}").`,
      415,
    );
  }

  const html = await readCapped(res, MAX_BYTES);
  const { document } = parseHTML(html);
  const article = new Readability(document as unknown as Document).parse();
  const text = (article?.textContent ?? "").replace(/\s+/g, " ").trim();

  if (text.length < 200) {
    throw new UserFacingError(
      "Couldn't find enough article text on that page (it may need JavaScript or be paywalled).",
      422,
    );
  }

  const title = article?.title?.trim() || document.querySelector("title")?.textContent?.trim() || null;
  return { url: url.toString(), title, text };
}
