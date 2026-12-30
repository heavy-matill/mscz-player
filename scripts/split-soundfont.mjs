#!/usr/bin/env node
// Splits a SoundFont into one file per instrument, so that the player only downloads what a score needs.
//
//   node split-soundfont.mjs <soundfont> <output folder> [--add] [song.mid | folder ...]
//
// <soundfont> is "generaluser", "msbasic", or a .sf2, .sf3 or .dls file or URL.
// With MIDI files (or folders of them), only the instruments they play are written.
// --add keeps the instruments already in the folder, except those written again.
import { createHash } from "node:crypto";
import { mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { BasicMIDI, BasicSoundBank, Modulator, SoundBankLoader } from "spessasynth_core";
import { choosePreset, describePatch, usedPatches } from "./patches.mjs";

const MUSESCORE = "https://raw.githubusercontent.com/musescore/MuseScore/v4.5/share/sound/";
const KNOWN = {
  generaluser: {
    url: "https://raw.githubusercontent.com/spessasus/SpessaSynth/6a6b126199013814b6eab43246e46b16295193f3/soundfonts/GeneralUserGS.sf3",
    license: async () =>
      "GeneralUser GS by S. Christian Collins, https://schristiancollins.com/generaluser.php\n" +
      "Split into one file per instrument. See the address above for its licence.\n",
  },
  msbasic: {
    url: `${MUSESCORE}MS%20Basic.sf3`,
    license: async () => new TextDecoder().decode(await download(`${MUSESCORE}MS%20Basic_License.md`)),
  },
};

async function download(url) {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`Download of ${url} failed (${response.status})`);
  return response.arrayBuffer();
}

const readFile = (path) => new Uint8Array(readFileSync(path)).buffer;

const args = process.argv.slice(2);
const add = args.includes("--add");
const [input, folder, ...paths] = args.filter((arg) => arg !== "--add");
if (!input || !folder) {
  console.error("Usage: mscz-split-soundfont <generaluser|msbasic|file|URL> <output folder> [--add] [song.mid | folder ...]");
  process.exit(1);
}
const songs = paths.flatMap((path) =>
  statSync(path).isDirectory()
    ? readdirSync(path).filter((name) => /\.midi?$/i.test(name)).map((name) => join(path, name))
    : [path],
);
// Without this, a folder without MIDI files would select all instruments.
if (paths.length && !songs.length) throw new Error(`No MIDI files in ${paths.join(", ")}`);

const known = KNOWN[input.toLowerCase()];
const source = known?.url ?? input;
await BasicSoundBank.ready;
const bank = SoundBankLoader.fromArrayBuffer(/^https?:/.test(source) ? await download(source) : readFile(source));
const presets = bank.presets.map((preset) => ({
  preset,
  program: preset.program,
  bankMSB: preset.isGMGSDrum ? 0 : preset.bankMSB,
  bankLSB: preset.isGMGSDrum ? 0 : preset.bankLSB,
  drum: preset.isGMGSDrum,
}));

let selected = presets;
if (songs.length) {
  const chosen = new Set();
  for (const song of songs) {
    for (const patch of usedPatches(BasicMIDI.fromArrayBuffer(readFile(song)))) {
      const preset = choosePreset(patch, presets);
      if (preset) chosen.add(preset);
      // A SoundFont which is added to others does not need to have everything.
      else if (!add) console.warn(`${basename(song)}: the SoundFont has no ${describePatch(patch)}`);
    }
  }
  selected = presets.filter((preset) => chosen.has(preset));
}

mkdirSync(folder, { recursive: true });
const manifestPath = join(folder, "manifest.json");
let previous = [];
try {
  previous = JSON.parse(readFileSync(manifestPath, "utf8")).presets;
} catch {
  // First run for this folder.
}

const entries = [];
let total = 0;
for (const { preset, program, bankMSB, bankLSB, drum } of selected) {
  const single = new BasicSoundBank();
  single.soundBankInfo = { ...bank.soundBankInfo };
  single.defaultModulators = bank.defaultModulators.map((modulator) => Modulator.copyFrom(modulator));
  single.clonePreset(preset);
  single.flush();
  const data = new Uint8Array(await single.writeSF3());
  // The content in the name lets browsers keep a file for as long as they like.
  const hash = createHash("sha256").update(data).digest("hex").slice(0, 8);
  const file = `${drum ? "drum-" : ""}${program}-${bankMSB}-${bankLSB}.${hash}.sf3`;
  writeFileSync(join(folder, file), data);
  entries.push({ file, name: preset.name, program, bankMSB, bankLSB, drum });
  total += data.byteLength;
}

const written = entries.length;
const sameInstrument = (a, b) =>
  a.drum === b.drum && a.program === b.program && a.bankMSB === b.bankMSB && a.bankLSB === b.bankLSB;
if (add) entries.push(...previous.filter((old) => !entries.some((entry) => sameInstrument(entry, old))));
for (const { file } of previous) {
  if (!entries.some((entry) => entry.file === file)) rmSync(join(folder, basename(file)), { force: true });
}
writeFileSync(manifestPath, JSON.stringify({ presets: entries }, null, 1));
if (known) writeFileSync(join(folder, `LICENSE-${input.toLowerCase()}.txt`), await known.license());
console.log(`${written} instruments, ${(total / 1e6).toFixed(1)} MB written to ${folder}`);
