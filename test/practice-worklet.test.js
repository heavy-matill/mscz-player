import assert from "node:assert/strict";
import { test } from "node:test";
import { BasicMIDI, IndexedByteArray, MIDIMessage, MIDITrack, SpessaSynthProcessor, SpessaSynthSequencer } from "spessasynth_core";
import { PracticeClock } from "../src/practice-worklet.js";

function harness(sampleRate = 1000) {
  const synth = { currentTime: 0 };
  const seeks = [];
  const seq = {
    pause() { this.paused = true; },
    play() { this.paused = false; },
    set currentTime(position) { seeks.push({ time: synth.currentTime, position, rate: this.playbackRate }); },
  };
  const clock = new PracticeClock({ synthesizer: synth, sequencers: [seq] }, sampleRate);
  const render = (frames) => {
    const outputs = [[new Float32Array(frames), new Float32Array(frames)]];
    clock.process(outputs, (slices) => {
      synth.currentTime += slices[0][0].length / sampleRate;
      return true;
    });
  };
  return { clock, seq, synth, seeks, render };
}

test("starts and repeats at audio sample boundaries without cumulative drift", () => {
  const { clock, seeks, render } = harness();
  clock.message({ action: "loop", loop: { start: 2, end: 2.3 } });
  clock.message({ action: "start", when: 0.05, offset: 2.1, rate: 0.5 });
  for (let i = 0; i < 80; i++) render(128);
  assert.ok(seeks.length > 10);
  for (const [index, seek] of seeks.entries()) {
    const expected = index ? 0.45 + (index - 1) * 0.6 : 0.05;
    assert.ok(Math.abs(seek.time - expected) < 0.00101, `${index}: ${seek.time} vs ${expected}`);
    assert.equal(seek.rate, 0.5);
    assert.ok(Math.abs(seek.position - (index ? 1.995 : 2.095)) < 0.00101);
  }
});

test("late starts catch up and stop cancels future repetitions", () => {
  const { clock, seq, synth, seeks, render } = harness();
  synth.currentTime = 3.25;
  clock.message({ action: "loop", loop: { start: 1, end: 2 } });
  clock.message({ action: "start", when: 1, offset: 1, rate: 1 });
  render(128);
  assert.ok(Math.abs(seeks[0].position - 1.245) < 1e-8);
  clock.message({ action: "stop" });
  assert.equal(seq.paused, true);
  render(3000);
  assert.equal(seeks.length, 1);
});

test("fractional passages stay in phase at non-integer playback rates", () => {
  const { clock, seeks, render } = harness(48000);
  const loop = { start: 0.3333, end: 0.6126 };
  const rate = 0.75;
  clock.message({ action: "loop", loop });
  clock.message({ action: "start", when: 0.0731, offset: loop.start, rate });
  for (let i = 0; i < 16000; i++) render(128);
  assert.ok(seeks.length > 100);
  for (const [index, seek] of seeks.entries()) {
    const expected = 0.0731 + index * (loop.end - loop.start) / rate;
    assert.ok(Math.abs(seek.time - expected) <= 1 / 48000 + 1e-8);
    assert.ok(Math.abs(seek.position - (loop.start - 0.005)) <= 1 / 48000);
  }
});

test("replacing or disabling a passage takes effect on the next start", () => {
  const { clock, seeks, render } = harness();
  clock.message({ action: "loop", loop: { start: 0, end: 0.2 } });
  clock.message({ action: "start", when: 0, offset: 0, rate: 1 });
  render(350);
  assert.equal(seeks.length, 2);
  clock.message({ action: "stop" });
  clock.message({ action: "loop", loop: null });
  clock.message({ action: "start", when: 0.5, offset: 0.3, rate: 2 });
  render(1000);
  assert.equal(seeks.length, 3);
  assert.equal(seeks[2].rate, 2);
});

test("stopping during a scheduled count-in cancels the pending start", () => {
  const { clock, seeks, render } = harness();
  clock.message({ action: "start", when: 2, offset: 0, rate: 1 });
  render(500);
  clock.message({ action: "stop" });
  render(3000);
  assert.deepEqual(seeks, []);
});

test("a late start beyond the song end does not restart at the beginning", () => {
  const { clock, seq, synth, seeks, render } = harness();
  seq.duration = 2;
  synth.currentTime = 3;
  clock.message({ action: "start", when: 1, offset: 1, rate: 1 });
  render(128);
  assert.deepEqual(seeks, []);
  assert.equal(seq.paused, true);
});

test("the real sequencer repeats MIDI notes on the worklet clock", async () => {
  const sampleRate = 48000;
  const midi = new BasicMIDI();
  midi.format = 0;
  midi.timeDivision = 480;
  const message = (ticks, status, ...data) => new MIDIMessage(ticks, status, new IndexedByteArray(data));
  const track = new MIDITrack();
  track.events = [
    message(0, 0x90, 60, 100), message(120, 0x80, 60, 0),
    message(240, 0x90, 62, 100), message(360, 0x80, 62, 0),
    message(960, 0x90, 64, 100), message(1080, 0x80, 64, 0), message(1080, 0x2f),
  ];
  midi.tracks = [track];
  const parsed = BasicMIDI.fromArrayBuffer(midi.writeMIDI());
  const synth = new SpessaSynthProcessor(sampleRate, { initialTime: 0 });
  await synth.ready;
  synth.createMIDIChannel();
  const seq = new SpessaSynthSequencer(synth);
  seq.preload = false;
  seq.skipToFirstNoteOn = false;
  seq.loadNewSongList([parsed]);
  const notes = [];
  synth.noteOn = (_channel, note) => notes.push({ note, time: synth.currentTime });
  const clock = new PracticeClock({ synthesizer: synth, sequencers: [seq] }, sampleRate);
  clock.message({ action: "loop", loop: { start: 0, end: 0.5 } });
  clock.message({ action: "start", when: 0.05, offset: 0, rate: 1 });
  try {
    for (let block = 0; block < 700; block++) {
      const output = [[new Float32Array(128), new Float32Array(128)]];
      clock.process(output, (channels) => {
        seq.processTick();
        synth.process(channels[0][0], channels[0][1]);
        return true;
      });
    }
    const starts = notes.filter(({ note }) => note === 60);
    assert.ok(starts.length >= 4);
    for (const [index, note] of starts.entries()) {
      assert.ok(Math.abs(note.time - (0.05 + index * 0.5)) <= 128 / sampleRate);
    }
    for (const [index, note] of notes.filter(({ note }) => note === 62).entries()) {
      assert.ok(Math.abs(note.time - (0.3 + index * 0.5)) <= 128 / sampleRate);
    }
    assert.equal(notes.some(({ note }) => note === 64), false);
  } finally {
    synth.destroy();
  }
});
