/**
 * @file ipfs.js
 * @description Reads a file from IPFS through a gateway, as JSON (the catalog
 * builder's metadata, umina-achala-chain#44) or as bytes (its photos, #45).
 * Public gateways are slow and refuse requests at times, so each read is
 * tried a few times, and a rate limit (HTTP 429) is waited out.
 */

import config from "../config/umina-achala.js";

const IPFS_URI = /^ipfs:\/\/([A-Za-z0-9]+)$/;
const IPFS_PATH_URI = /^ipfs:\/\/([A-Za-z0-9]+(?:\/[A-Za-z0-9._-]+)*)$/;

/** The gateway: IPFS_GATEWAY when set, else UA's default, ending in "/". */
export function ipfsGateway(env = process.env) {
  const gateway = env.IPFS_GATEWAY || config.ipfsGateway;
  return gateway.endsWith("/") ? gateway : `${gateway}/`;
}

/** The CID of an ipfs://<cid> URI, or null when it is not one. */
export function cidOfUri(uri) {
  const m = IPFS_URI.exec(String(uri ?? "").trim());
  return m ? m[1] : null;
}

/**
 * The IPFS path of an ipfs://<cid> or ipfs://<cid>/<file> URI, or null when it
 * is not one. Only letters, digits, ".", "_" and "-" in a file name, and no
 * "." or ".." segment, so the path is also safe as a folder name.
 */
export function ipfsPathOfUri(uri) {
  const m = IPFS_PATH_URI.exec(String(uri ?? "").trim());
  if (!m || m[1].split("/").some((s) => s === "." || s === "..")) return null;
  return m[1];
}

/** The CID in an NFT's on-chain metadata as the mirror node gives it (base64), or null. */
export function cidOfNftMetadata(base64) {
  if (typeof base64 !== "string") return null;
  return cidOfUri(Buffer.from(base64, "base64").toString("utf8"));
}

/** Thrown when a file was read but is not JSON: a problem with the file, not the gateway. */
export class NotJsonError extends Error {}

/**
 * How long to wait after a 429 (too many requests): the gateway's Retry-After
 * (seconds, or an HTTP date) when it gives one, else `waitMs` doubled on each
 * 429 in a row; never more than `maxMs`.
 * @param {{ headers?: { get?: (name: string) => string | null } }} response
 * @param {number} count the 429s so far for this file, 1 for the first
 * @returns {number} milliseconds
 */
export function rateLimitWait(response, count, { waitMs = 10000, maxMs = 120000, now = Date.now() } = {}) {
  const header = response?.headers?.get?.("retry-after");
  let ms = waitMs * 2 ** (count - 1);
  if (header) {
    const seconds = Number(header);
    const date = Date.parse(header);
    if (Number.isFinite(seconds) && seconds >= 0) ms = seconds * 1000;
    else if (Number.isFinite(date)) ms = Math.max(0, date - now);
  }
  return Math.min(ms, maxMs);
}

/** Thrown when the gateway still answers 429 after every wait. */
export class RateLimitedError extends Error {}

/**
 * Reads one file through the gateway with `read(response)`. A failed request
 * (network error, timeout or a status other than 200) is tried again, up to
 * `tries` times in all, waiting longer each time; then it throws. A 429 (the
 * gateway's rate limit, umina-achala-chain#51) does not use up a try: it waits
 * as rateLimitWait says, up to `rateLimitTries` times for the file, then
 * throws RateLimitedError.
 */
async function readThroughGateway(
  path,
  read,
  {
    gateway = ipfsGateway(),
    fetchFn = fetch,
    tries = 3,
    waitMs = 2000,
    timeoutMs = 30000,
    rateLimitTries = 5,
    rateLimitWaitMs = 10000,
    rateLimitMaxMs = 120000,
    sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  } = {},
) {
  const url = `${gateway}${path}`;
  let lastError;
  let limited = 0;
  for (let attempt = 1; attempt <= tries; attempt++) {
    try {
      const response = await fetchFn(url, { signal: AbortSignal.timeout(timeoutMs) });
      if (response.status === 429) {
        if (++limited > rateLimitTries) {
          throw new RateLimitedError(`cannot read ${url}: the gateway still answers HTTP 429 (too many requests) after ${rateLimitTries} waits`);
        }
        await sleep(rateLimitWait(response, limited, { waitMs: rateLimitWaitMs, maxMs: rateLimitMaxMs }));
        attempt--;
        continue;
      }
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      return { url, body: await read(response) };
    } catch (err) {
      if (err instanceof RateLimitedError) throw err;
      lastError = err;
      if (attempt < tries) await sleep(waitMs * attempt);
    }
  }
  throw new Error(`cannot read ${url} after ${tries} tries: ${lastError.message}`);
}

/**
 * Reads the JSON file with this CID through the gateway, with retries (see
 * readThroughGateway). A file that is not JSON throws NotJsonError at once.
 * @param {string} cid
 * @param {{ gateway?: string, fetchFn?: typeof fetch, tries?: number, waitMs?: number, timeoutMs?: number, rateLimitTries?: number, rateLimitWaitMs?: number, rateLimitMaxMs?: number, sleep?: (ms: number) => Promise<void> }} [options]
 * @returns {Promise<any>}
 */
export async function fetchIpfsJson(cid, options) {
  const { url, body } = await readThroughGateway(cid, (r) => r.text(), options);
  try {
    return JSON.parse(body);
  } catch {
    throw new NotJsonError(`${url} is not JSON`);
  }
}

/**
 * Reads the file at this IPFS path (a CID, or <cid>/<file>) through the
 * gateway as bytes, with retries (see readThroughGateway).
 * @returns {Promise<Buffer>}
 */
export async function fetchIpfsBytes(path, options) {
  const { body } = await readThroughGateway(path, async (r) => Buffer.from(await r.arrayBuffer()), options);
  return body;
}
