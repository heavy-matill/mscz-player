import assert from "node:assert/strict";
import { test } from "node:test";
import { BasicMIDI, IndexedByteArray, MIDIMessage, MIDITrack } from "spessasynth_core";
import { groupTracks, prepareMidi } from "../src/midi.ts";
import { alignToTempos, measureAt, measureStart, rehearsalMarkers, timeSignatureMap } from "../src/timeline.ts";

test("rehearsal marks become markers at the first pass of their measure", () => {
  const events = [{ elid: 0, position: 0 }, { elid: 1, position: 2000 }, { elid: 0, position: 4000 }, { elid: 1, position: 6000 }];
  const marks = [{ measure: 1, name: "A" }, { measure: 9, name: "Unplayed" }];
  assert.deepEqual(rehearsalMarkers(marks, events), { 2: "A" });
});

const message = (ticks: number, status: number, ...data: number[]) =>
  new MIDIMessage(ticks, status, new IndexedByteArray(data));

function file(tracks: { name: string; port: number; channel: number }[]): ArrayBuffer {
  const midi = new BasicMIDI();
  midi.format = 1;
  midi.timeDivision = 480;
  midi.tracks = tracks.map(({ name, port, channel }, index) => {
    const track = new MIDITrack();
    track.events = [
      message(0, 0x03, ...Buffer.from(name)),
      message(0, 0x21, port),
      ...(index === 0 ? [message(0, 0x51, 0x07, 0xa1, 0x20), message(1920, 0x58, 3, 2, 24, 8)] : []),
      message(0, 0x90 | channel, 60, 100),
      message(480, 0x80 | channel, 60, 0),
      message(1920, 0x2f),
    ];
    return track;
  });
  return midi.writeMIDI();
}

test("staves of one part are grouped", () => {
  assert.deepEqual(groupTracks(["Flute", "Piano", "Piano"], ["Flute", "Keys"]), {
    names: ["Flute", "Keys"],
    partOfTrack: [0, 1, 1],
  });
});

test("parts sharing a channel on different ports get separate synth channels", () => {
  const prepared = prepareMidi(
    file([
      { name: "Trumpet", port: 0, channel: 0 },
      { name: "Sax", port: 1, channel: 0 },
      { name: "Snare", port: 0, channel: 9 },
      { name: "Drums", port: 1, channel: 9 },
    ]),
    ["Trumpet", "Sax", "Snare", "Drums"],
  );
  assert.deepEqual(prepared.channels, [[0], [1], [9], [25]]);
  assert.equal(prepared.channelCount, 26);

  const output = BasicMIDI.fromArrayBuffer(prepared.binary);
  const played = output.tracks.flatMap((track) =>
    track.events
      .filter((event) => (event.statusByte & 0xf0) === 0x90)
      .map((event) => track.port * 16 + (event.statusByte & 0x0f)),
  );
  assert.deepEqual(played.sort((a, b) => a - b), [0, 1, 9, 25]);
  assert.deepEqual(prepared.tempos, { 0: 500000 });
});

test("the metronome gets the written meter at every played measure", () => {
  const events = [0, 1, 0, 1].map((elid, index) => ({ elid, position: index * 2000 }));
  assert.deepEqual(timeSignatureMap(["4/4", "3/4"], events, { 0: 500000 }), { 0: "4/4", 2: "3/4", 4: "4/4", 6: "3/4" });
  // A one-beat pickup: its bar starts three beats before the song.
  const pickup = [{ elid: 0, position: 0 }, { elid: 1, position: 500 }];
  assert.deepEqual(timeSignatureMap(["4/4", "4/4"], pickup, { 0: 500000 }), { "-1.5": "4/4", 0.5: "4/4" });
});

test("measures next to a tempo change are moved onto it", () => {
  const events = [{ elid: 0, position: 0 }, { elid: 1, position: 2000 }, { elid: 2, position: 4000 }];
  const aligned = alignToTempos(events, { 0: 500000, 2.0006: 400000 });
  assert.deepEqual(aligned.map((event) => event.position), [0, 2000.6, 4000]);
});

test("playback time maps to written measures across repeats", () => {
  const events = [0, 1, 0, 1].map((elid, index) => ({ elid, position: index * 2000 }));
  assert.deepEqual(measureAt(events, 5, 8), { measure: 0, fraction: 0.5 });
  assert.deepEqual(measureAt(events, 8, 8), { measure: 1, fraction: 1 });
  assert.equal(measureStart(events, 1, 3), 6);
  assert.equal(measureStart(events, 1, 0), 2);
});
