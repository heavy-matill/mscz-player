import type { BasicMIDI } from "spessasynth_core";

export interface Patch {
  program: number;
  bankMSB: number;
  bankLSB: number;
  drum: boolean;
}

export function usedPatches(midi: BasicMIDI): Patch[];
export function choosePreset<T extends Patch>(patch: Patch, presets: T[]): T | undefined;
export function describePatch(patch: Patch): string;
