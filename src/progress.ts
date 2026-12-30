export type Step = "score" | "notation" | "playback" | "sounds" | "drawing";
export type SoundsState = "ready" | "cached" | "download";

const ORDER: Step[] = ["score", "notation", "playback", "sounds", "drawing"];

/** Typical seconds per step. They only set how much of the bar each step gets. */
export function expectedSeconds(engineCached: boolean, sounds: SoundsState): Record<Step, number> {
  return {
    score: engineCached ? 4.4 : 13,
    notation: 0.5,
    playback: 0.2,
    sounds: { ready: 0, cached: 1.4, download: 10 }[sounds],
    drawing: 0.7,
  };
}

/** Estimates the percentage of a load from the expected duration of its steps. */
export class LoadProgress {
  private expected: Record<Step, number>;
  private now: () => number;
  private step: Step = "score";
  private started: number;
  private measured: number | null = null;
  private highest = 0;

  constructor(expected: Record<Step, number>, now = () => performance.now() / 1000) {
    this.expected = expected;
    this.now = now;
    this.started = now();
  }

  start(step: Step): void {
    this.step = step;
    this.started = this.now();
    this.measured = null;
  }

  /** Real progress of the current step from 0 to 1, where it is known. */
  setFraction(fraction: number): void {
    this.measured = fraction;
  }

  get percent(): number {
    const total = ORDER.reduce((sum, step) => sum + this.expected[step], 0);
    const done = ORDER.slice(0, ORDER.indexOf(this.step)).reduce((sum, step) => sum + this.expected[step], 0);
    const ratio = (this.now() - this.started) / (this.expected[this.step] || 1);
    // A step that takes longer than expected slows down instead of stopping or finishing.
    const guessed = ratio < 0.7 ? ratio : 0.7 + 0.29 * (1 - Math.exp((0.7 - ratio) / 0.6));
    // The rest of a measured step is the work after the download.
    const fraction = this.measured === null ? guessed : this.measured * 0.9;
    this.highest = Math.max(this.highest, Math.floor((100 * (done + fraction * this.expected[this.step])) / total));
    return this.highest;
  }
}
