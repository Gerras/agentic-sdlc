import type { Harness, Wake } from "@earendil-works/pi-durable";

/** Connects one CLI owner's resume to Pi's native wake callbacks. A parked task may still be live. */
export function durableActivity() {
  let parked: (() => void) | undefined;
  return {
    /** Ignore initial notifications from Harness.open until the owner resumes work. */
    onWake(wake: Wake) {
      if (!wake.active) {
        parked?.();
      }
    },

    /** Arm before resume so immediate completion and an interrupted wait both reach the caller. */
    async resumeUntilParked(harness: Harness, closedMessage?: string) {
      const inactive = Promise.withResolvers<void>();
      parked = inactive.resolve;
      harness.resume();
      if (harness.wake().active) {
        await Promise.race([
          inactive.promise,
          harness.closed.then((end) => {
            throw new Error(closedMessage ?? `Durable closed: ${end.kind}`);
          }),
        ]);
      }
    },
  };
}
