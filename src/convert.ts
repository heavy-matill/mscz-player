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

export async function convert(
  data: Uint8Array,
  onStep: (step: string) => void,
  engineUrl: string,
): Promise<Conversion> {
  onStep("Loading MuseScore engine…");
  // The comments stop bundlers from trying to resolve the URL at build time.
  const WebMscore = (await import(/* @vite-ignore */ /* webpackIgnore: true */ engineUrl)).default as WebMscore;
  onStep("Reading score…");
  // Every load starts its own Web Worker.
  const score = await WebMscore.load("mscz", data);
  try {
    const metadata = await score.metadata();
    onStep("Creating notation…");
    // MuseScore writes segno and coda in texts as music-font glyphs, which browser fonts lack.
    const musicXml = (await score.saveXml()).replaceAll("\uE047", "𝄋").replaceAll("\uE048", "𝄌");
    onStep("Creating playback data…");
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
