#!/usr/bin/env node
// Exports everything the player needs to open a score without converting it in the browser:
// MIDI, plus PDF and bar positions of the full score and of every part.
//
//   node export-score.mjs "My Song.mscz" [output folder]
//
// Set MUSESCORE to the MuseScore executable if it is not in the default place. Needs MuseScore 4.5+.
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, extname, join, resolve } from "node:path";

const DEFAULTS = {
  win32: "C:\\Program Files\\MuseScore 4\\bin\\MuseScore4.exe",
  darwin: "/Applications/MuseScore 4.app/Contents/MacOS/mscore",
};
const museScore = process.env.MUSESCORE ?? DEFAULTS[process.platform] ?? "mscore";

const [input, outputFolder] = process.argv.slice(2);
if (!input) {
  console.error('Usage: node export-score.mjs "score.mscz" [output folder]');
  process.exit(1);
}
const score = resolve(input);
const folder = resolve(outputFolder ?? dirname(score));
const name = basename(score, extname(score));
const temp = mkdtempSync(join(tmpdir(), "mscz-export-"));

function run(output, args) {
  rmSync(output, { force: true });
  const result = spawnSync(museScore, [...args, "-o", output]);
  if (result.error) throw result.error;
  if (result.status !== 0 || !existsSync(output)) throw new Error(`MuseScore could not write ${output}`);
}

function exportSheet(source, target) {
  run(join(folder, `${target}.pdf`), [source]);
  // The positions scale with the resolution; the player expects this one.
  run(join(folder, `${target}.mpos`), ["-r", "1200", source]);
  console.log(`${target}.pdf, ${target}.mpos`);
}

try {
  mkdirSync(folder, { recursive: true });
  run(join(folder, `${name}.mid`), [score]);
  console.log(`${name}.mid`);
  exportSheet(score, name);

  const list = join(temp, "parts.json");
  run(list, ["--score-parts", score]);
  const { parts, partsBin } = JSON.parse(readFileSync(list, "utf8"));
  parts.forEach((part, index) => {
    const file = join(temp, "part.mscz");
    writeFileSync(file, Buffer.from(partsBin[index], "base64"));
    exportSheet(file, `${name} - ${part.replace(/[<>:"/\\|?*]/g, "_")}`);
  });
} finally {
  rmSync(temp, { recursive: true, force: true });
}
