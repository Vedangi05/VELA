// Detects when the shopper has finished speaking, from microphone loudness (dB).
// Adapts to the room: it first measures background noise, then waits for speech
// that's clearly louder, then for a pause.

export type SilenceVerdict = 'continue' | 'end' | 'no_speech';

export type SilenceOptions = {
  calibrateMs?: number; // measure background noise for this long
  speechAboveDb?: number; // speech = this much louder than background
  silenceAboveDb?: number; // "quiet again" = within this much of background
  endAfterSilenceMs?: number; // pause length that ends the turn
  giveUpMs?: number; // stop if nobody speaks for this long
};

export function createSilenceDetector(opts: SilenceOptions = {}) {
  const calibrateMs = opts.calibrateMs ?? 400;
  const speechAbove = opts.speechAboveDb ?? 10;
  const silenceAbove = opts.silenceAboveDb ?? 5;
  const endAfter = opts.endAfterSilenceMs ?? 1300;
  const giveUp = opts.giveUpMs ?? 7000;

  let floor = Infinity;
  let loudSamples = 0;
  let spoke = false;
  let quietSince: number | null = null;

  return {
    /** Feed one loudness reading (dB, e.g. -60 quiet … 0 loud) taken `t` ms after recording started. */
    feed(db: number | undefined, t: number): SilenceVerdict {
      if (db === undefined || !Number.isFinite(db)) return t > giveUp * 2 ? 'end' : 'continue';
      if (t < calibrateMs) {
        floor = Math.min(floor, db);
        return 'continue';
      }
      if (!Number.isFinite(floor)) floor = db;
      // Background can drift down (e.g. noise stops); follow it slowly.
      if (db < floor) floor = db;

      if (db > floor + speechAbove) {
        loudSamples++;
        if (loudSamples >= 2) spoke = true;
        quietSince = null;
        return 'continue';
      }
      loudSamples = 0;
      if (!spoke) return t > giveUp ? 'no_speech' : 'continue';
      if (db <= floor + silenceAbove) {
        if (quietSince === null) quietSince = t;
        if (t - quietSince >= endAfter) return 'end';
      } else {
        quietSince = null;
      }
      return 'continue';
    },
    get spoke() {
      return spoke;
    },
  };
}
