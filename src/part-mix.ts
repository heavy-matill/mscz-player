import type { AudioMixer } from "stemmixer.js";

/** `playAlong` mutes the active part, `solo` all others, `custom` leaves the mixer to the user. */
export type MixMode = "playAlong" | "solo" | "custom";

type Mixer = Pick<AudioMixer, "snapshot" | "setTrackMuted" | "setTrackSolo">;

/**
 * Applies a `MixMode` to the mixer's mute and solo switches, so that they show what is heard.
 * The user's own switches are restored in `custom` mode.
 */
export class PartMix {
  private mixer: Mixer;
  private chosen: MixMode = "custom";
  private part: number | null = null;
  // The user's switches, while others are applied.
  private saved: { mutes: boolean[]; solos: boolean[] } | null = null;
  private applying = false;

  constructor(mixer: Mixer) {
    this.mixer = mixer;
  }

  /** Without an active part, e.g. with all parts shown, the mix is always `custom`. */
  get mode(): MixMode {
    return this.part === null ? "custom" : this.chosen;
  }

  setMode(mode: MixMode): void {
    this.chosen = mode;
    this.apply();
  }

  setPart(part: number | null): void {
    this.part = part;
    this.apply();
  }

  /** Call before the tracks are replaced. The chosen mode is kept. */
  reset(): void {
    this.part = null;
    this.saved = null;
  }

  /**
   * Call on mixer changes. A switch changed by the user turns the mix into `custom`, keeping what
   * is heard; returns whether that happened.
   */
  update({ mutes, solos }: { mutes: boolean[]; solos: boolean[] }): boolean {
    if (!this.saved || this.applying) return false;
    if (!solos.some(Boolean) && mutes.every((muted, index) => muted === this.isMuted(index))) return false;
    this.saved = null;
    this.chosen = "custom";
    return true;
  }

  private isMuted(index: number): boolean {
    return this.mode === "playAlong" ? index === this.part : index !== this.part;
  }

  private apply(): void {
    const { mutes, solos } = this.mixer.snapshot();
    let switches: { mutes: boolean[]; solos: boolean[] };
    if (this.mode !== "custom" && mutes.length) {
      this.saved ??= { mutes: [...mutes], solos: [...solos] };
      switches = { mutes: mutes.map((_, index) => this.isMuted(index)), solos: mutes.map(() => false) };
    } else if (this.saved) {
      switches = this.saved;
      this.saved = null;
    } else return;
    this.applying = true;
    switches.mutes.forEach((muted, index) => {
      this.mixer.setTrackSolo(index, switches.solos[index]);
      this.mixer.setTrackMuted(index, muted);
    });
    this.applying = false;
  }
}
