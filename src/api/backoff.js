// -----------------------------------------------------------------------------
// Pauses after a refusal: a 429 or a 5xx of a source stops the reads of what
// it refused for a while, growing with each failure in a row, and never
// shorter than what the server's `Retry-After` asks.
//
// A pause covers one key: the whole service for a rate limit (a 429 says "you
// are asking too much", whatever you ask), one request (one stop) for a
// server error, so that one stop the server chokes on never silences the
// others.
//
// The decisions read a monotonic clock (`performance.now()`): a wall clock
// set back by NTP would otherwise stretch a pause by hours, or end it at once.
// The pauses live in memory only: the integration keeps nothing in /data, and
// a restart costs at most one request to each source before the server says
// again how long to wait.
// -----------------------------------------------------------------------------

/** The shortest and the longest pause. */
export const MIN_PAUSE_MS = 60_000;
export const MAX_PAUSE_MS = 6 * 60 * 60_000;

let clock = () => performance.now();

/** Replace the monotonic clock (tests). @param {() => number} next */
export function setBackoffClock(next) {
  clock = next ?? (() => performance.now());
}

/** The monotonic time, in milliseconds. */
export function monotonicNow() {
  return clock();
}

/** Thrown instead of a request while its pause runs. */
export class PausedError extends Error {
  /** @param {string} what @param {number} remainingMs */
  constructor(what, remainingMs) {
    super(`${what} paused for ${Math.ceil(remainingMs / 1000)} s after a refusal`);
    this.name = 'PausedError';
    this.remainingMs = remainingMs;
  }
}

/** The pauses of one source. */
export function createBackoff() {
  /** @type {Map<string, { until: number, failures: number }>} */
  const pauses = new Map();
  return {
    /** Milliseconds left in the pause of `key` (0: free to ask). */
    remaining(key) {
      const pause = pauses.get(key);
      if (!pause) return 0;
      return Math.max(0, pause.until - clock());
    },
    /**
     * A refusal: the next pause doubles from a minute, bounded to six hours,
     * and is at least what the server asked.
     * @param {string} key
     * @param {number | undefined} retryAfter milliseconds, from the server
     * @returns {number} the pause, in milliseconds
     */
    fail(key, retryAfter) {
      const now = clock();
      const failures = (pauses.get(key)?.failures ?? 0) + 1;
      const grown = MIN_PAUSE_MS * 2 ** Math.min(failures - 1, 20);
      const wait = Math.min(MAX_PAUSE_MS, Math.max(grown, retryAfter ?? 0, MIN_PAUSE_MS));
      pauses.set(key, { until: now + wait, failures });
      return wait;
    },
    /** A success ends the pause and the run of failures. */
    succeed(key) {
      pauses.delete(key);
    },
    clear() {
      pauses.clear();
    },
  };
}
