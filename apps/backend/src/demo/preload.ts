/**
 * Loaded into the demo's backend with `node --import`, before any app code.
 *
 * Can hold the clock at one time, so screenshots taken months apart show the
 * same date and figures. Timers are left alone, so polling still happens.
 *
 * Blocks `fetch`, the backend's way to Twitch and the campaign tracker: in
 * the demo those answers come from python/demo. Web Push does not use it, so
 * a browser that turns on notifications still gets them.
 */
if (process.env.DEMO_FROZEN_AT_MS !== undefined) {
  const frozenAt = Number(process.env.DEMO_FROZEN_AT_MS);
  const RealDate = Date;
  globalThis.Date = class extends RealDate {
    constructor(...args: [] | [string | number | Date]) {
      if (args.length === 0) super(frozenAt);
      else super(...args);
    }

    static override now(): number {
      return frozenAt;
    }
  } as DateConstructor;
}

globalThis.fetch = () => Promise.reject(new Error("the demo does not use the internet"));
