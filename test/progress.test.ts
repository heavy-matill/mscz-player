import assert from "node:assert/strict";
import { test } from "node:test";
import { LoadProgress } from "../src/progress.ts";

const expected = { score: 4, notation: 1, playback: 0, sounds: 4, drawing: 1 };

test("weights steps by their expected duration and never reaches 100 early", () => {
  let time = 0;
  const progress = new LoadProgress(expected, () => time);
  time = 2;
  assert.equal(progress.percent, 20);
  time = 1000;
  assert.ok(progress.percent >= 38 && progress.percent < 40, "an overrunning step stays within its share");
  progress.start("sounds");
  assert.equal(progress.percent, 50);
  progress.start("drawing");
  time = 2000;
  assert.ok(progress.percent >= 98 && progress.percent < 100);
});

test("follows measured progress and never goes backwards", () => {
  let time = 0;
  const progress = new LoadProgress(expected, () => time);
  progress.start("sounds");
  time = 3;
  progress.setFraction(0.5);
  assert.equal(progress.percent, 68);
  progress.setFraction(0.1);
  assert.equal(progress.percent, 68);
});
