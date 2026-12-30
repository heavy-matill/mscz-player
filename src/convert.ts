import type { Step } from "./progress.ts";
import type { MeasureEvent } from "./timeline.ts";

export interface Conversion {
  title: string;
  partNames: string[];
  musicXml: string;
  midi: Uint8Array;
  measures: MeasureEvent[];
}

interface Score {
  metadata(): Promise<{ title: string; parts: { name: string }[] }>;
  saveXml(): Promise<string>;
  saveMidi(expandRepeats: boolean, exportRpns: boolean): Promise<Uint8Array>;
  measurePositions(): Promise<{ events: MeasureEvent[] }>;
  destroy(soft: boolean): void;
}

interface WebMscore {
  load(format: "mscz", data: Uint8Array): Promise<Score>;
}

async function load(data: Uint8Array, engineUrl: string): Promise<Score> {
  // The comments stop bundlers from trying to resolve the URL at build time.
  const WebMscore = (await import(/* @vite-ignore */ /* webpackIgnore: true */ engineUrl)).default as WebMscore;
  // Every load starts its own Web Worker.
  return WebMscore.load("mscz", data);
}

// MuseScore writes segno and coda in texts as music-font glyphs, which browser fonts lack.
const saveMusicXml = async (score: Score) =>
  (await score.saveXml()).replaceAll("\uE047", "𝄋").replaceAll("\uE048", "𝄌");

/** Only what the notation view needs, for scores that are played from MuseScore's exports. */
export async function toMusicXml(data: Uint8Array, engineUrl: string): Promise<string> {
  const score = await load(data, engineUrl);
  try {
    return await saveMusicXml(score);
  } finally {
    score.destroy(false);
  }
}

export async function convert(
  data: Uint8Array,
  onStep: (step: Step) => void,
  engineUrl: string,
): Promise<Conversion> {
  onStep("score");
  const score = await load(data, engineUrl);
  try {
    const metadata = await score.metadata();
    onStep("notation");
    const musicXml = await saveMusicXml(score);
    onStep("playback");
    const midi = await score.saveMidi(true, true);
    const { events } = await score.measurePositions();
    return {
      title: metadata.title,
      partNames: metadata.parts.map((part) => part.name),
      musicXml,
      midi,
      measures: events,
    };
  } finally {
    // A hard destroy ends the worker; reusing one for a second score can crash the engine.
    score.destroy(false);
  }
}
