// -----------------------------------------------------------------------------
// Reading the configuration at (re)connection, retried without end.
//
// `getConfig()` can fail right after a connection (Gladys restarting, a slow
// database): the integration would otherwise sit there with the defaults and
// no device refreshed until the next reconnection. It is retried, spaced
// (10 s doubling to 5 minutes), with a status line that says so; a newer
// connection or a disconnection cancels the pending retry.
// -----------------------------------------------------------------------------

export const FIRST_RETRY_MS = 10_000;
export const MAX_RETRY_MS = 5 * 60_000;

export const CONFIG_UNREADABLE = {
  en: 'Could not read the configuration from Gladys: trying again shortly.',
  fr: 'Impossible de lire la configuration depuis Gladys : nouvel essai sous peu.',
};

/**
 * @param {{ getConfig: () => Promise<object>,
 *   setConnectionStatus: (ok: boolean, message: object) => Promise<void> }} gladys
 * @param {{ onConfig: (raw: object) => Promise<void>, log?: (err: Error) => void,
 *   setTimer?: typeof setTimeout, clearTimer?: typeof clearTimeout }} options
 */
export function createConfigLoader(
  gladys,
  { onConfig, log = () => {}, setTimer = setTimeout, clearTimer = clearTimeout },
) {
  let generation = 0;
  let timer = null;

  const cancel = () => {
    generation += 1;
    if (timer) clearTimer(timer);
    timer = null;
  };

  async function attempt(current, delay) {
    let raw;
    try {
      raw = await gladys.getConfig();
    } catch (err) {
      if (current !== generation) return;
      log(err);
      await gladys.setConnectionStatus(false, CONFIG_UNREADABLE).catch(() => {});
      if (current !== generation) return;
      timer = setTimer(() => {
        timer = null;
        return attempt(current, Math.min(delay * 2, MAX_RETRY_MS)).catch(log);
      }, delay);
      return;
    }
    if (current !== generation) return;
    await onConfig(raw);
  }

  return {
    /** A (re)connection: read now, retry on failure. */
    start() {
      cancel();
      return attempt(generation, FIRST_RETRY_MS);
    },
    /** A disconnection or a shutdown: no retry left behind. */
    stop: cancel,
  };
}
