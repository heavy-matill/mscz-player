import { AudioMixer, mountStyledControls } from "stemmixer.js";
import { PROCESSOR_URL, SOUNDFONT_URL, WEBMSCORE_URL } from "./config.ts";
import { convert } from "./convert.ts";
import { prepareMidi } from "./midi.ts";
import { expectedSeconds, LoadProgress, type Step } from "./progress.ts";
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

/** Where the large files come from. Set these to host them yourself instead of using public CDNs. */
export interface MsczPlayerOptions {
  /** `webmscore.cdn.mjs` of webmscore 1.2.1, next to its data files. */
  webmscoreUrl?: string;
  /** A SoundFont with General MIDI instruments. */
  soundfontUrl?: string;
  /** `spessasynth_processor.min.js` of the installed spessasynth_lib version. */
  processorUrl?: string;
}

export interface MsczPlayer {
  /** Loads a score. Rejects if it cannot be opened or another one is still loading. */
  open(file: File): Promise<void>;
  /** Stops playback and removes the player. */
  destroy(): void;
}

const STEP_LABELS: Record<Step, string> = {
  score: "Reading score…",
  notation: "Creating notation…",
  playback: "Creating playback data…",
  sounds: "Loading instrument sounds…",
  drawing: "Drawing notation…",
};
// Set once webmscore was downloaded, after which the browser normally has it cached.
const ENGINE_KEY = "mscz-player:engine";

function engineWasLoaded(url: string): boolean {
  try {
    return localStorage.getItem(ENGINE_KEY) === url;
  } catch {
    return false;
  }
}

function rememberEngine(url: string): void {
  try {
    localStorage.setItem(ENGINE_KEY, url);
  } catch {
    // Storage can be blocked; only the progress estimate suffers.
  }
}

const TEMPLATE = `
  <div class="mscz-player__header">
    <div class="mscz-player__row">
      <label class="mscz-player__open">Open .mscz<input type="file" accept=".mscz" /></label>
      <h2>MSCZ Player</h2>
      <span role="status">Choose or drop a MuseScore file. It stays in your browser.</span>
      <span class="mscz-player__loading" hidden><progress max="100" aria-label="Loading score"></progress> <span></span></span>
    </div>
    <div class="mscz-player__transport"></div>
    <div class="mscz-player__row">
      <label>Show <select disabled></select></label>
      <label>Tempo <input class="mscz-player__tempo" type="range" min="50" max="150" step="5" value="100" /> <span class="mscz-player__tempo-value">100%</span></label>
      <label><input class="mscz-player__follow" type="checkbox" checked /> Follow</label>
      <span class="mscz-player__bar"></span>
    </div>
  </div>
  <div class="mscz-player__main">
    <div class="mscz-player__score"><div class="mscz-player__sheet"></div></div>
  </div>`;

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

/** Adds a player to `host`, which determines its size. */
export function mountMsczPlayer(host: HTMLElement, options: MsczPlayerOptions = {}): MsczPlayer {
  const root = document.createElement("div");
  root.className = "mscz-player";
  root.tabIndex = 0;
  root.innerHTML = TEMPLATE;
  host.append(root);

  const element = <T extends HTMLElement = HTMLElement>(selector: string) => root.querySelector(selector) as T;
  const fileInput = element<HTMLInputElement>("input[type=file]");
  const status = element("[role=status]");
  const title = element("h2");
  const bar = element(".mscz-player__bar");
  const tempo = element<HTMLInputElement>(".mscz-player__tempo");
  const tempoValue = element(".mscz-player__tempo-value");
  const follow = element<HTMLInputElement>(".mscz-player__follow");
  const partSelect = element<HTMLSelectElement>("select");

  const mixer = new AudioMixer({ metronomeEnabled: false });
  const synth = new SynthSource(mixer.context, {
    soundfontUrl: options.soundfontUrl ?? SOUNDFONT_URL,
    processorUrl: options.processorUrl ?? PROCESSOR_URL,
  });
  const unmountControls = mountStyledControls(element(".mscz-player__transport"), mixer);

  let measures: MeasureEvent[] = [];
  let busy = false;
  let destroyed = false;
  let frameRequest = 0;
  let progress: LoadProgress | null = null;
  const loading = element(".mscz-player__loading");

  function showProgress(): void {
    loading.hidden = !progress;
    if (!progress) return;
    const percent = progress.percent;
    loading.querySelector("progress")!.value = percent;
    loading.querySelector("span")!.textContent = `${percent}%`;
  }

  const ready = () => !busy && mixer.snapshot().duration > 0;
  const view = new ScoreView(element(".mscz-player__score"), element(".mscz-player__sheet"), (measure) => {
    const start = measureStart(measures, measure, mixer.snapshot().playTime);
    if (ready() && start !== null) mixer.seek(start);
  });

  const report = (message: string) => (status.textContent = message);

  /** Must run during a user gesture so that the browser allows audio. */
  function unlockAudio(): void {
    if (mixer.context.state === "suspended") void mixer.context.resume();
  }

  async function open(file: File): Promise<void> {
    if (destroyed) throw new Error("The player was destroyed");
    if (busy) throw new Error("Another score is still loading");
    busy = true;
    fileInput.disabled = true;
    partSelect.disabled = true;
    try {
      // Empties the transport, so the previous score cannot be played while this one loads.
      await mixer.load([]);
      if (!file.name.toLowerCase().endsWith(".mscz")) throw new Error("Please choose a .mscz file");
      const data = new Uint8Array(await file.arrayBuffer());
      const engineUrl = options.webmscoreUrl ?? WEBMSCORE_URL;
      progress = new LoadProgress(expectedSeconds(engineWasLoaded(engineUrl), await synth.soundsState()));
      const step = (next: Step) => {
        progress?.start(next);
        report(STEP_LABELS[next]);
        showProgress();
      };
      const score = await convert(data, step, engineUrl);
      rememberEngine(engineUrl);
      const midi = prepareMidi(score.midi.slice().buffer, score.partNames);
      const source = await synth.load(midi, step, (fraction) => progress?.setFraction(fraction));
      if (destroyed) return;
      step("drawing");
      measures = alignToTempos(score.measures, midi.tempos);
      const { marks, signatures } = readScore(score.musicXml);
      await view.load(score.musicXml);
      if (destroyed) return;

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
      // So that the space bar starts playback.
      if (root.contains(document.activeElement)) root.focus({ preventScroll: true });
    } catch (error) {
      console.error(error);
      report(`Could not open ${file.name}: ${error instanceof Error ? error.message : String(error)}`);
      throw error;
    } finally {
      busy = false;
      progress = null;
      showProgress();
      fileInput.disabled = false;
      fileInput.value = "";
    }
  }

  // Failures are already shown in the status line.
  const openFromUser = (file: File | undefined) => {
    unlockAudio();
    if (file && !busy) void open(file).catch(() => {});
  };

  fileInput.addEventListener("change", () => openFromUser(fileInput.files?.[0]));
  root.addEventListener("pointerdown", unlockAudio);
  root.addEventListener("dragover", (event) => event.preventDefault());
  root.addEventListener("drop", (event) => {
    event.preventDefault();
    openFromUser(event.dataTransfer?.files[0]);
  });
  tempo.addEventListener("input", () => (tempoValue.textContent = `${tempo.value}%`));
  tempo.addEventListener("change", () => mixer.setPlaybackRate(Number(tempo.value) / 100));
  partSelect.addEventListener("change", () => {
    view.showPart(partSelect.value === "all" ? null : Number(partSelect.value));
  });
  root.addEventListener("keydown", (event) => {
    if (event.code !== "Space" || !ready() || event.target !== root) return;
    event.preventDefault();
    unlockAudio();
    if (mixer.snapshot().playing) mixer.pause();
    else void mixer.play();
  });

  // A frame loop rather than a mixer subscription, so the cursor also returns after re-rendering.
  function frame(): void {
    if (progress) showProgress();
    if (ready()) {
      const { playTime, duration, playing } = mixer.snapshot();
      const played = measureAt(measures, playTime, duration);
      bar.textContent = `Bar ${(played?.measure ?? 0) + 1}`;
      if (played) view.moveCursor(played.measure, played.fraction, follow.checked && playing);
    }
    frameRequest = requestAnimationFrame(frame);
  }
  frameRequest = requestAnimationFrame(frame);

  return {
    open,
    destroy: () => {
      if (destroyed) return;
      destroyed = true;
      cancelAnimationFrame(frameRequest);
      view.destroy();
      unmountControls();
      mixer.destroy();
      root.remove();
    },
  };
}
