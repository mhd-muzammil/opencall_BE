/**
 * Time limits for the FieldEZ worker's jobs, and a watchdog for the loop that runs them.
 *
 * The worker runs its jobs one after another and awaited each with no limit. On 19 Nov 2026
 * the SLA job stopped partway through its ticket look-ups -- no error, no network traffic,
 * just a promise that never settled -- and the loop waited on it for six days. The WIP job
 * behind it, the one that uploads Flex WIP and generates the Open Call Report, never ran
 * again, so no report was made and every call added since was missing from Today's calls.
 * The restart-after-N-failures guard never fired, because a job that never finishes never
 * fails. It did the same thing again the morning it was restarted.
 *
 * `withDeadline` turns "never finishes" into a failure the loop already knows how to handle.
 * `startWatchdog` covers whatever is left: if the loop stops making progress for any reason,
 * the process exits and the container's restart policy brings it back clean.
 */

export class JobTimeoutError extends Error {
  constructor(label: string, ms: number) {
    super(`${label} took longer than ${Math.round(ms / 60000)} min -- stopped`);
    this.name = "JobTimeoutError";
  }
}

/**
 * `work`, or a JobTimeoutError once `ms` have passed. The work itself is not cancelled --
 * a promise cannot be -- so the caller must cut off what it was using (here: close the
 * browser, which fails every pending Playwright call). Its late result or error is dropped.
 */
export function withDeadline<T>(work: Promise<T>, ms: number, label: string): Promise<T> {
  if (!(ms > 0)) return work;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new JobTimeoutError(label, ms)), ms);
  });
  // A job abandoned at its deadline may still reject later; that must not surface as an
  // unhandled rejection and take the process down with it.
  work.catch(() => {});
  return Promise.race([work, deadline]).finally(() => clearTimeout(timer));
}

export interface Watchdog {
  /** The loop made progress. */
  beat(): void;
  stop(): void;
}

/**
 * Calls `onStall` (once) when `beat` has not been called for `maxSilenceMs`.
 * The timer is unref'd, so it never keeps a finished process alive.
 */
export function startWatchdog(options: {
  maxSilenceMs: number;
  checkEveryMs?: number;
  now?: () => number;
  onStall: (silentForMs: number) => void;
}): Watchdog {
  const now = options.now ?? Date.now;
  let last = now();
  let fired = false;
  const timer = setInterval(() => {
    const silent = now() - last;
    if (!fired && silent > options.maxSilenceMs) {
      fired = true;
      options.onStall(silent);
    }
  }, options.checkEveryMs ?? 60_000);
  timer.unref?.();
  return {
    beat() {
      last = now();
    },
    stop() {
      clearInterval(timer);
    },
  };
}
