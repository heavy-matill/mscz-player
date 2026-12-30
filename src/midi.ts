import { BasicMIDI, IndexedByteArray, MIDIMessage, MIDITrack } from "spessasynth_core";
import { usedPatches, type Patch } from "../scripts/patches.mjs";

const TRACK_NAME = 0x03;
const MARKER = 0x06;
const END_OF_TRACK = 0x2f;
const TEMPO = 0x51;
const MIDI_PORT = 0x21;
const TIME_SIGNATURE = 0x58;
const DRUM_CHANNEL = 9;

export interface PreparedMidi {
  binary: ArrayBuffer;
  /** Synth channels used by each part, in score order. */
  channels: number[][];
  channelCount: number;
  /** The instruments that play notes. */
  patches: Patch[];
  partNames: string[];
  /** Microseconds per quarter note, keyed by song seconds. */
  tempos: Record<number, number>;
  timeSignatures: { time: number; signature: string }[];
  /** Rehearsal marks at every played position, as exported by MuseScore 4.5 or newer. */
  markers: { time: number; name: string }[];
}

// MuseScore writes texts as UTF-8 and ends markers with a null byte.
const readText = (data: Uint8Array) => new TextDecoder().decode(data).replace(/\0+$/, "");

/**
 * Assigns every track to a part. webmscore writes one track per staff, so a piano
 * has two consecutive tracks with the same name.
 */
export function groupTracks(trackNames: string[], partNames: string[]): { names: string[]; partOfTrack: number[] } {
  if (trackNames.length === partNames.length) {
    return { names: partNames, partOfTrack: trackNames.map((_, index) => index) };
  }
  const names: string[] = [];
  const partOfTrack = trackNames.map((name, index) => {
    if (index === 0 || name !== trackNames[index - 1]) names.push(name);
    return names.length - 1;
  });
  return { names: names.length === partNames.length ? partNames : names, partOfTrack };
}

/**
 * MuseScore reuses channel numbers across MIDI ports. Giving each part its own
 * synth channels makes muting and volume per part reliable.
 */
export function prepareMidi(source: ArrayBuffer, partNames: string[]): PreparedMidi {
  const midi = BasicMIDI.fromArrayBuffer(source);
  const trackNames = midi.tracks.map((track) => {
    const name = track.events.find((event) => event.statusByte === TRACK_NAME);
    return name ? readText(name.data) : "";
  });
  const { names, partOfTrack } = groupTracks(trackNames, partNames);

  const channels: number[][] = names.map(() => []);
  const assigned = new Map<string, number>();
  const events = new Map<number, MIDIMessage[]>();
  const meta: MIDIMessage[] = [];
  const markers: MIDIMessage[] = [];
  let nextMelodic = 0;
  let nextDrum = DRUM_CHANNEL;
  let lastTick = 0;

  midi.tracks.forEach((track, trackIndex) => {
    const part = partOfTrack[trackIndex];
    let port = track.port;
    for (const event of track.events) {
      lastTick = Math.max(lastTick, event.ticks);
      const status = event.statusByte;
      if (status === MIDI_PORT) port = event.data[0];
      else if (status === TEMPO || status === TIME_SIGNATURE) meta.push(event);
      else if (status === MARKER) markers.push(event);
      else if (status >= 0x80 && status < 0xf0) {
        const channel = status & 0x0f;
        const key = `${part}:${port}:${channel}`;
        let target = assigned.get(key);
        if (target === undefined) {
          // Synth channels 9, 25, 41, ... are the drum channels.
          if (channel === DRUM_CHANNEL) {
            target = nextDrum;
            nextDrum += 16;
          } else {
            if (nextMelodic % 16 === DRUM_CHANNEL) nextMelodic++;
            target = nextMelodic++;
          }
          assigned.set(key, target);
          channels[part].push(target);
          events.set(target, []);
        }
        const remapped = ((status & 0xf0) | (target % 16)) as typeof status;
        events.get(target)!.push(new MIDIMessage(event.ticks, remapped, event.data));
      }
    }
  });

  meta.sort((a, b) => a.ticks - b.ticks);
  const createTrack = (port: number, content: MIDIMessage[]) => {
    const track = new MIDITrack();
    track.events = [
      new MIDIMessage(0, MIDI_PORT, new IndexedByteArray([port])),
      ...content.sort((a, b) => a.ticks - b.ticks),
      new MIDIMessage(lastTick, END_OF_TRACK, new IndexedByteArray(0)),
    ];
    return track;
  };
  const output = new BasicMIDI();
  output.format = 1;
  output.timeDivision = midi.timeDivision;
  output.tracks = [
    createTrack(0, meta),
    // Ascending order, because the synth numbers ports in the order it first meets them.
    ...[...events.keys()]
      .sort((a, b) => a - b)
      .map((channel) => createTrack(Math.floor(channel / 16), events.get(channel)!)),
  ];

  const { tempos, secondsAt } = tempoMap(meta, midi.timeDivision);
  return {
    binary: output.writeMIDI(),
    channels,
    channelCount: Math.max(0, ...assigned.values()) + 1,
    patches: usedPatches(output),
    partNames: names,
    tempos,
    timeSignatures: meta
      .filter((event) => event.statusByte === TIME_SIGNATURE)
      .map((event) => ({ time: secondsAt(event.ticks), signature: `${event.data[0]}/${2 ** event.data[1]}` })),
    markers: markers
      .sort((a, b) => a.ticks - b.ticks)
      .map((event) => ({ time: secondsAt(event.ticks), name: readText(event.data) })),
  };
}

function tempoMap(meta: MIDIMessage[], ticksPerQuarter: number) {
  const changes = [{ tick: 0, seconds: 0, tempo: 500_000 }];
  const secondsAt = (tick: number) => {
    const change = changes.filter((candidate) => candidate.tick <= tick).at(-1)!;
    return change.seconds + ((tick - change.tick) / ticksPerQuarter) * (change.tempo / 1_000_000);
  };
  const tempos: Record<number, number> = {};
  for (const event of meta) {
    if (event.statusByte !== TEMPO) continue;
    const tempo = (event.data[0] << 16) | (event.data[1] << 8) | event.data[2];
    const seconds = secondsAt(event.ticks);
    changes.push({ tick: event.ticks, seconds, tempo });
    tempos[seconds] = tempo;
  }
  if (tempos[0] === undefined) tempos[0] = 500_000;
  return { tempos, secondsAt };
}
