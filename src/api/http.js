// -----------------------------------------------------------------------------
// The one place this integration talks HTTP.
//
// Node 22+ ships `fetch`: no dependency. Every request carries a timeout (a
// stalled socket must not hold a poll forever) and a User-Agent naming the
// integration, which is what an open-data operator looks for in its logs
// before blocking an anonymous client.
// -----------------------------------------------------------------------------

import { readFileSync } from 'node:fs';

// The package name is the repository name: one source for the sister
// integrations.
const { name, version } = JSON.parse(
  readFileSync(new URL('../../package.json', import.meta.url), 'utf8'),
);

export const USER_AGENT = `${name}/${version} (+https://github.com/LM1LC3N7/${name})`;

// One request to the operator or to the bike share answers in well under a
// second; ten seconds is a stalled connection, not a slow server.
export const REQUEST_TIMEOUT_MS = 10_000;

/**
 * `fetch` with the integration's timeout and User-Agent.
 *
 * @param {string} url
 * @param {{ headers?: Record<string, string> }} [options]
 * @returns {Promise<Response>}
 */
export function request(url, { headers = {} } = {}) {
  return fetch(url, {
    headers: { 'User-Agent': USER_AGENT, ...headers },
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });
}

/**
 * The body of a response, never more than `maxBytes`: a server that answers
 * a page of HTML, or a feed gone wrong, must not fill the container's memory.
 * A declared length over the bound is refused before reading anything; an
 * undeclared one is cut while streaming. The request timeout covers the body.
 *
 * @param {Response} response
 * @param {number} maxBytes
 * @returns {Promise<Uint8Array>}
 */
export async function readBounded(response, maxBytes) {
  const declared = Number(response.headers.get('content-length'));
  if (Number.isFinite(declared) && declared > maxBytes) {
    await response.body?.cancel().catch(() => {});
    throw new ResponseTooLargeError(maxBytes);
  }
  if (!response.body) return new Uint8Array(0);
  const chunks = [];
  let size = 0;
  const reader = response.body.getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > maxBytes) {
      await reader.cancel().catch(() => {});
      throw new ResponseTooLargeError(maxBytes);
    }
    chunks.push(value);
  }
  const body = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    body.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return body;
}

/** Thrown when a response is larger than what the integration reads. */
export class ResponseTooLargeError extends Error {
  /** @param {number} maxBytes */
  constructor(maxBytes) {
    super(`response larger than ${maxBytes} bytes, not read`);
    this.name = 'ResponseTooLargeError';
  }
}

/** The text of a bounded body (UTF-8). */
export async function readBoundedText(response, maxBytes) {
  return new TextDecoder().decode(await readBounded(response, maxBytes));
}

/** The JSON of a bounded body; a body that is not JSON throws a SyntaxError. */
export async function readBoundedJson(response, maxBytes) {
  return JSON.parse(await readBoundedText(response, maxBytes));
}

/**
 * Read and drop the body of a refused response, whatever its Content-Type
 * (the real service may answer an HTML page): it frees the connection, and
 * never throws.
 * @param {Response} response
 */
export async function discardBody(response) {
  await readBounded(response, 64 * 1024).catch(() => {});
}

/**
 * The wait a `Retry-After` header asks for, in milliseconds, or undefined.
 * The header holds seconds or an HTTP date; a date is compared with the
 * server's own `Date` header (the container's clock may be off), and an
 * unreadable value is ignored rather than guessed.
 *
 * @param {Response} response
 * @returns {number | undefined}
 */
export function retryAfterMs(response) {
  const value = response.headers.get('retry-after')?.trim();
  if (!value) return undefined;
  if (/^\d+$/.test(value)) return Number(value) * 1000;
  const until = Date.parse(value);
  const serverNow = Date.parse(response.headers.get('date') ?? '');
  if (!Number.isFinite(until) || !Number.isFinite(serverNow)) return undefined;
  return Math.max(0, until - serverNow);
}
