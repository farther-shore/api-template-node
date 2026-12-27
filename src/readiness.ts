// ---------------------------------------------------------------------------
// readiness.ts — why `GET /readyz` answers 503.
//
// The probe is open, so its answer says only one word from a fixed set. The
// reason in full, with the platform's own code and message, is in the log.
// ---------------------------------------------------------------------------

import { ErrorCode } from "@farthershore/backend";

/**
 * Every `error` a not-ready `GET /readyz` can carry. The Go, Python and Rust
 * templates answer the same words for the same causes.
 */
export const NotReadyCode = {
  /** The first attempt to load the configuration has not finished. */
  STARTING: "starting",
  /** The platform refused the secret key. */
  KEY_REJECTED: "key_rejected",
  /** The process was told to stop. */
  STOPPING: "stopping",
  /** Anything else: the platform could not be reached, or refused the load. */
  UNAVAILABLE: "unavailable",
} as const;

export type NotReadyCode = (typeof NotReadyCode)[keyof typeof NotReadyCode];

/** The not-ready word for a failed attempt to load the configuration. */
export function notReadyCodeFor(error: unknown): NotReadyCode {
  const code = (error as { code?: unknown } | null | undefined)?.code;
  if (code === ErrorCode.INVALID_TOKEN) return NotReadyCode.KEY_REJECTED;
  return NotReadyCode.UNAVAILABLE;
}

/**
 * What startup and shutdown tell the readiness probe. The SDK alone decides
 * whether the service is ready; this only remembers why it is not.
 */
export class Readiness {
  private cause: NotReadyCode = NotReadyCode.STARTING;
  private stopping = false;

  /** An attempt to load the configuration failed with `error`. */
  loadFailed(error: unknown): void {
    this.cause = notReadyCodeFor(error);
  }

  /**
   * The configuration loaded. If the SDK says it is not ready after this,
   * the cause is none of the ones startup can name.
   */
  loaded(): void {
    this.cause = NotReadyCode.UNAVAILABLE;
  }

  /** The process was told to stop. There is no way back. */
  stop(): void {
    this.stopping = true;
  }

  /**
   * Why the service is not ready, or `null` when it is.
   *
   * @param sdkReady Whether the SDK has its configuration.
   */
  notReady(sdkReady: boolean): NotReadyCode | null {
    if (this.stopping) return NotReadyCode.STOPPING;
    if (sdkReady) return null;
    return this.cause;
  }
}
