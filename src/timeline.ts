/** One played measure, repeats expanded. `position` is in milliseconds. */
export interface MeasureEvent {
  elid: number;
  position: number;
}

export interface PlayedMeasure {
  /** Index of the written measure. */
  measure: number;
  /** How far playback is through this measure, 0 to 1. */
  fraction: number;
}

export function measureAt(events: MeasureEvent[], seconds: number, duration: number): PlayedMeasure | null {
  if (!events.length) return null;
  const time = seconds * 1000;
  let low = 0;
  let high = events.length - 1;
  while (low < high) {
    const middle = Math.ceil((low + high) / 2);
    if (events[middle].position <= time + 1) low = middle;
    else high = middle - 1;
  }
  const start = events[low].position;
  const end = events[low + 1]?.position ?? duration * 1000;
  const fraction = end > start ? (time - start) / (end - start) : 0;
  return { measure: events[low].elid, fraction: Math.min(Math.max(fraction, 0), 1) };
}

/**
 * Measure positions are whole milliseconds. Moves those next to a tempo change exactly onto it,
 * so that a count-in from that measure does not use the previous tempo.
 */
export function alignToTempos(events: MeasureEvent[], tempos: Record<number, number>): MeasureEvent[] {
  const changes = Object.keys(tempos).map((time) => Number(time) * 1000);
  return events.map((event) => ({
    ...event,
    position: changes.find((change) => Math.abs(change - event.position) < 2) ?? event.position,
  }));
}

/**
 * Time signatures for the metronome, one per played measure so that each starts a new bar.
 * `signatures` holds the written signature of each measure. The MIDI file cannot be used:
 * it contains signatures such as 32/4 for long rests.
 */
export function timeSignatureMap(
  signatures: string[],
  events: MeasureEvent[],
  tempos: Record<number, number>,
): Record<number, string> {
  const entries = events.map((event) => [event.position / 1000, signatures[event.elid] ?? "4/4"] as const);
  if (entries.length > 1) {
    const [beats, beatType] = entries[0][1].split("/").map(Number);
    const barStart = entries[1][0] - ((tempos[0] / 1_000_000) * 4 * beats) / beatType;
    // A pickup counts as the end of a full bar, so it starts before the song does.
    if (barStart < entries[0][0] - 0.01) entries[0] = [barStart, entries[0][1]];
  }
  return Object.fromEntries(entries);
}

/** Timeline markers (seconds to name) at the first pass of each measure with a rehearsal mark. */
export function rehearsalMarkers(
  marks: { measure: number; name: string }[],
  events: MeasureEvent[],
): Record<number, string> {
  const markers: Record<number, string> = {};
  for (const { measure, name } of marks) {
    const first = events.find((event) => event.elid === measure);
    if (first && name) markers[first.position / 1000] = name;
  }
  return markers;
}

const barLength = (signature: string) => {
  const [beats, beatType] = signature.split("/").map(Number);
  return beats / beatType;
};

/** Written signature of each measure, taken from the changes in a MIDI file. */
export function signaturesByMeasure(
  changes: { time: number; signature: string }[],
  events: MeasureEvent[],
): string[] {
  const at = (event: MeasureEvent) =>
    changes.filter((change) => change.time <= event.position / 1000 + 0.01).at(-1)?.signature ?? "4/4";
  const signatures: string[] = [];
  for (const event of events) signatures[event.elid] ??= at(event);
  // MuseScore gives a pickup its own short signature; the metronome needs the meter it belongs to.
  if (events.length > 1 && barLength(at(events[0])) < barLength(at(events[1]))) {
    signatures[events[0].elid] = at(events[1]);
  }
  return signatures;
}

/** The written measure of each MIDI marker, leaving out repeat passes. */
export function marksByMeasure(
  markers: { time: number; name: string }[],
  events: MeasureEvent[],
): { measure: number; name: string }[] {
  return markers.flatMap(({ time, name }) => {
    const played = events.filter((event) => event.position <= time * 1000 + 10).at(-1);
    const first = played && events.find((event) => event.elid === played.elid);
    return played && played === first ? [{ measure: played.elid, name }] : [];
  });
}

/** Start time of a written measure, preferring the repeat pass at or after `from` (seconds). */
export function measureStart(events: MeasureEvent[], measure: number, from: number): number | null {
  const passes = events.filter((event) => event.elid === measure);
  const pass = passes.find((event) => event.position >= from * 1000 - 1) ?? passes.at(-1);
  return pass ? pass.position / 1000 : null;
}
