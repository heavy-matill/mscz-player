import { AudioMixer, mountStyledControls } from "stemmixer.js";
import "stemmixer.js/styled-controls.css";
import { convert } from "./convert.ts";
import { prepareMidi } from "./midi.ts";
import { ScoreView } from "./score-view.ts";
import { SynthSource } from "./synth-source.ts";
import {
  alignToTempos,
  measureAt,
  measureStart,
  rehearsalMarkers,
  timeSignatureMap,
  type MeasureEvent,
} from "./timeline.ts";
import "./styles.css";

const element = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const fileInput = element<HTMLInputElement>("file");
const exampleButton = element<HTMLButtonElement>("example");
const status = element("status");
const title = element("title");
const bar = element("bar");
const tempo = element<HTMLInputElement>("tempo");
const tempoValue = element("tempo-value");
const follow = element<HTMLInputElement>("follow");
const partSelect = element<HTMLSelectElement>("part");

const mixer = new AudioMixer({ metronomeEnabled: false });
const synth = new SynthSource(mixer.context);
mountStyledControls(element("player"), mixer);

let measures: MeasureEvent[] = [];
let busy = false;

const ready = () => !busy && mixer.snapshot().duration > 0;
const view = new ScoreView(element("score"), element("sheet"), (measure) => {
  const start = measureStart(measures, measure, mixer.snapshot().playTime);
  if (ready() && start !== null) mixer.seek(start);
});

const report = (message: string) => (status.textContent = message);

/** Must run during a user gesture so that the browser allows audio. */
function unlockAudio(): void {
  if (mixer.context.state !== "running") void mixer.context.resume();
}

function readScore(musicXml: string) {
  const score = new DOMParser().parseFromString(musicXml, "application/xml");
  const marks = [...score.querySelectorAll("part")].flatMap((part) =>
    [...part.querySelectorAll(":scope > measure")].flatMap((node, measure) =>
      [...node.querySelectorAll("rehearsal")].map((mark) => ({ measure, name: mark.textContent?.trim() ?? "" })),
    ),
  );
  let signature = "4/4";
  const signatures = [...(score.querySelector("part")?.querySelectorAll(":scope > measure") ?? [])].map((node) => {
    const beats = node.querySelector("time > beats")?.textContent;
    const beatType = node.querySelector("time > beat-type")?.textContent;
    // Additive meters are written as e.g. "3+2".
    if (beats && beatType) signature = `${beats.split("+").reduce((sum, beat) => sum + Number(beat), 0)}/${beatType}`;
    return signature;
  });
  return { marks, signatures };
}

async function open(file: File): Promise<void> {
  if (busy) return;
  busy = true;
  fileInput.disabled = true;
  exampleButton.disabled = true;
  partSelect.disabled = true;
  try {
    // Empties the transport, so the previous score cannot be played while this one loads.
    await mixer.load([]);
    if (!file.name.toLowerCase().endsWith(".mscz")) throw new Error("Please choose a .mscz file");
    const score = await convert(new Uint8Array(await file.arrayBuffer()), report);
    const midi = prepareMidi(score.midi.slice().buffer, score.partNames);
    const source = await synth.load(midi, report);
    report("Drawing notation…");
    measures = alignToTempos(score.measures, midi.tempos);
    const { marks, signatures } = readScore(score.musicXml);
    await view.load(score.musicXml);

    const name = score.title || file.name.replace(/\.mscz$/i, "");
    title.textContent = name;
    partSelect.replaceChildren(
      ...midi.partNames.slice(0, view.partCount).map((part, index) => new Option(part, String(index))),
      new Option("All parts", "all"),
    );
    view.showPart(0);
    mixer.loadSource(source, name, {
      tempos: midi.tempos,
      timeSignatures: timeSignatureMap(signatures, measures, midi.tempos),
      markers: rehearsalMarkers(marks, measures),
    });
    mixer.setPlaybackRate(Number(tempo.value) / 100);
    partSelect.disabled = false;
    report("Ready. Click a bar to jump there.");
  } catch (error) {
    console.error(error);
    report(`Could not open ${file.name}: ${error instanceof Error ? error.message : String(error)}`);
  } finally {
    busy = false;
    fileInput.disabled = false;
    exampleButton.disabled = false;
    fileInput.value = "";
  }
}

async function openExample(): Promise<void> {
  const name = "Orange Hour.mscz";
  exampleButton.disabled = true;
  try {
    // Relative, so that it also works when the app is hosted in a subfolder.
    const response = await fetch(`examples/${encodeURIComponent(name)}`);
    if (!response.ok) throw new Error(`download failed (${response.status})`);
    await open(new File([await response.blob()], name));
  } catch (error) {
    console.error(error);
    report(`Could not load the example: ${error instanceof Error ? error.message : String(error)}`);
  } finally {
    exampleButton.disabled = busy;
  }
}

exampleButton.addEventListener("click", () => {
  unlockAudio();
  void openExample();
});

fileInput.addEventListener("change", () => {
  unlockAudio();
  const file = fileInput.files?.[0];
  if (file) void open(file);
});
document.addEventListener("dragover", (event) => event.preventDefault());
document.addEventListener("drop", (event) => {
  event.preventDefault();
  unlockAudio();
  const file = event.dataTransfer?.files[0];
  if (file) void open(file);
});

tempo.addEventListener("input", () => (tempoValue.textContent = `${tempo.value}%`));
tempo.addEventListener("change", () => mixer.setPlaybackRate(Number(tempo.value) / 100));
partSelect.addEventListener("change", () => {
  view.showPart(partSelect.value === "all" ? null : Number(partSelect.value));
});
document.addEventListener("keydown", (event) => {
  if (event.code !== "Space" || !ready() || event.target !== document.body) return;
  event.preventDefault();
  if (mixer.snapshot().playing) mixer.pause();
  else void mixer.play();
});

// A frame loop rather than a mixer subscription, so the cursor also returns after re-rendering.
function frame(): void {
  if (ready()) {
    const { playTime, duration, playing } = mixer.snapshot();
    const played = measureAt(measures, playTime, duration);
    bar.textContent = `Bar ${(played?.measure ?? 0) + 1}`;
    if (played) view.moveCursor(played.measure, played.fraction, follow.checked && playing);
  }
  requestAnimationFrame(frame);
}
requestAnimationFrame(frame);
