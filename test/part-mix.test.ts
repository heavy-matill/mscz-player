import assert from "node:assert/strict";
import { test } from "node:test";
import { PartMix } from "../src/part-mix.ts";

function setup() {
  const state = { mutes: [false, false, true], solos: [true, false, false] };
  // Reports every change like the mixer, also in the middle of applying a mode.
  const changed = () => mix.update(state);
  const mix: PartMix = new PartMix({
    snapshot: () => ({ ...state }) as never,
    setTrackMuted: (index, muted) => ((state.mutes[index] = muted), void changed()),
    setTrackSolo: (index, solo) => ((state.solos[index] = solo), void changed()),
  });
  return { state, mix };
}

test("play along and solo follow the active part, and custom restores the user's switches", () => {
  const { state, mix } = setup();
  mix.setPart(1);
  mix.setMode("playAlong");
  assert.deepEqual(state, { mutes: [false, true, false], solos: [false, false, false] });
  mix.setMode("solo");
  assert.deepEqual(state.mutes, [true, false, true]);
  mix.setPart(2);
  assert.deepEqual(state.mutes, [true, true, false]);

  // All parts
  mix.setPart(null);
  assert.equal(mix.mode, "custom");
  assert.deepEqual(state, { mutes: [false, false, true], solos: [true, false, false] });
  mix.setPart(0);
  assert.equal(mix.mode, "solo");
  mix.setMode("custom");
  assert.deepEqual(state, { mutes: [false, false, true], solos: [true, false, false] });
});

test("a switch changed by the user turns the mix into custom and stays", () => {
  const { state, mix } = setup();
  mix.setPart(0);
  mix.setMode("playAlong");
  state.mutes[1] = true;
  assert.equal(mix.update(state), true);
  assert.equal(mix.mode, "custom");
  mix.setPart(2);
  assert.deepEqual(state.mutes, [true, true, false]);
});
