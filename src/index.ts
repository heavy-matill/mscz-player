import { AudioMixer, mountStyledControls } from "stemmixer.js";
import { MS_BASIC_URL, PDF_WORKER_URL, PROCESSOR_URL, SOUNDFONT_URL, WEBMSCORE_URL } from "./config.ts";
import { convert, toMusicXml } from "./convert.ts";
import { findPart, fromFiles, type ScoreExport } from "./export-files.ts";
import { prepareMidi, type PreparedMidi } from "./midi.ts";
import { PartMix, type MixMode } from "./part-mix.ts";
import { download, PdfView, readPositions, type PdfSheet } from "./pdf-view.ts";
import { expectedSeconds, LoadProgress, type Step } from "./progress.ts";
import { ScoreView } from "./score-view.ts";
import { SynthSource } from "./synth-source.ts";
import {
  alignToTempos,
  marksByMeasure,
  measureAt,
  measureStart,
  rehearsalMarkers,
  signaturesByMeasure,
  timeSignatureMap,
  type MeasureEvent,
} from "./timeline.ts";

export type { PdfSheet, ScoreExport };

export interface Sound {
  name: string;
  /**
   * A `.sf2`, `.sf3` or `.dls` file, or a folder written by `split-soundfont.mjs` (ending in `/`),
   * of which only the instruments of the score are downloaded.
   */
  url: string;
}

/** Where the large files come from. Set these to host them yourself instead of using public CDNs. */
export interface MsczPlayerOptions {
  /** `webmscore.cdn.mjs` of webmscore 1.2.1, next to its data files. */
  webmscoreUrl?: string;
  /** Instrument sounds to choose from, the first one is selected. Default: GeneralUser GS and MS Basic. */
  sounds?: Sound[];
  /** Shorthand for a single entry in `sounds`. */
  soundfontUrl?: string;
  /** `spessasynth_processor.min.js` of the installed spessasynth_lib version. */
  processorUrl?: string;
  /** `pdf.worker.min.mjs` of the installed pdfjs-dist version, only used for PDF sheets. */
  pdfWorkerUrl?: string;
}

export interface MsczPlayer {
  /**
   * Loads a `.mscz` file, or MuseScore's exports of a score. Rejects if it cannot be opened or
   * another one is still loading. `options.sheets` is only used with a `.mscz` file.
   */
  open(source: File | ScoreExport, options?: { sheets?: PdfSheet[] }): Promise<void>;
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
      <label class="mscz-player__open">Open score<input type="file" accept=".mscz,.mid,.midi,.mpos,.pdf" multiple /></label>
      <h2>MSCZ Player</h2>
      <span role="status">Choose or drop a .mscz file, or MIDI, .mpos and PDF exports. They stay in your browser.</span>
      <span class="mscz-player__loading" hidden><progress max="100" aria-label="Loading score"></progress> <span></span></span>
    </div>
    <div class="mscz-player__transport"></div>
    <div class="mscz-player__row">
      <label>Show <select disabled></select></label>
      <span class="mscz-player__mix" role="group" aria-label="Mix of the shown part">
        <button type="button" value="playAlong" title="Mute the shown part and play it yourself" disabled>Play along</button>
        <button type="button" value="solo" title="Hear only the shown part" disabled>Solo</button>
        <button type="button" value="custom" title="Use the mute and solo switches of the mixer" aria-pressed="true">Custom</button>
      </span>
      <label>Sound <select class="mscz-player__sound"></select></label>
      <label class="mscz-player__open" title="A .sf2, .sf3 or .dls file whose instruments replace the selected ones">Own SoundFont<input class="mscz-player__own" type="file" accept=".sf2,.sf3,.dls" /></label>
      <button type="button" class="mscz-player__own-remove" hidden></button>
      <label class="mscz-player__pdf-toggle" hidden><input type="checkbox" checked /> PDF sheets</label>
      <label>Tempo <input class="mscz-player__tempo" type="range" min="50" max="150" step="5" value="100" /> <span class="mscz-player__tempo-value">100%</span></label>
      <label><input class="mscz-player__follow" type="checkbox" checked /> Follow</label>
      <span class="mscz-player__bar"></span>
    </div>
  </div>
  <div class="mscz-player__main">
    <div class="mscz-player__score mscz-player__notation"><div class="mscz-player__sheet"></div></div>
    <div class="mscz-player__score mscz-player__pdf mscz-player__inactive"></div>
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
  return { marks, signatures, partCount: score.querySelectorAll("part-list > score-part").length };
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
  const soundSelect = element<HTMLSelectElement>(".mscz-player__sound");
  const ownInput = element<HTMLInputElement>(".mscz-player__own");
  const ownRemove = element<HTMLButtonElement>(".mscz-player__own-remove");

  const sounds =
    options.sounds ??
    (options.soundfontUrl
      ? [{ name: "SoundFont", url: options.soundfontUrl }]
      : [
          { name: "GeneralUser GS", url: SOUNDFONT_URL },
          { name: "MS Basic", url: MS_BASIC_URL },
        ]);
  soundSelect.replaceChildren(...sounds.map((sound) => new Option(sound.name, sound.url)));

  const mixer = new AudioMixer({ metronomeEnabled: false });
  const synth = new SynthSource(mixer.context, options.processorUrl ?? PROCESSOR_URL);
  const unmountControls = mountStyledControls(element(".mscz-player__transport"), mixer);
  const partMix = new PartMix(mixer);
  const mixButtons = [...root.querySelectorAll<HTMLButtonElement>(".mscz-player__mix button")];
  const showMix = () => {
    for (const button of mixButtons) {
      button.setAttribute("aria-pressed", String(button.value === partMix.mode));
      button.disabled = button.value !== "custom" && (partSelect.disabled || partSelect.value === "all");
    }
  };
  const unsubscribeMix = mixer.subscribe((state) => {
    if (partMix.update(state)) showMix();
  });

  let measures: MeasureEvent[] = [];
  let busy = false;
  // Of the loaded score, to load them from other sounds.
  let patches: PreparedMidi["patches"] | null = null;
  let soundsUrl = soundSelect.value;
  let ownName = "";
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
  const seekToBar = (events: MeasureEvent[], bar: number) => {
    const start = measureStart(events, bar, mixer.snapshot().playTime);
    if (ready() && start !== null) mixer.seek(start);
  };
  const notation = element(".mscz-player__notation");
  const view = new ScoreView(notation, element(".mscz-player__sheet"), (measure) => seekToBar(measures, measure));
  const pdfPane = element(".mscz-player__pdf");
  const pdfView = new PdfView(pdfPane, options.pdfWorkerUrl ?? PDF_WORKER_URL, seekToBar);
  const pdfToggle = element(".mscz-player__pdf-toggle");
  const pdfCheckbox = pdfToggle.querySelector("input")!;
  let sheets: PdfSheet[] = [];
  let tempos: Record<number, number> = {};
  let partNames: string[] = [];
  let shownSheet: PdfSheet | undefined;
  let hasNotation = true;
  // Set for exported scores until their .mscz was converted for the notation view.
  let pendingNotation: { score: string | Blob; musicXml?: Promise<string> } | null = null;

  const report = (message: string) => (status.textContent = message);
  const readyMessage = "Ready. Click a bar to jump there.";

  const selectedPart = () => (partSelect.value === "all" ? null : Number(partSelect.value));

  const sheetFor = (selected: number | null) =>
    sheets.find((sheet) =>
      selected === null
        ? sheet.part === undefined
        : sheet.part !== undefined && findPart(sheet.part, partNames) === selected,
    );

  async function showNotation(selected: number | null): Promise<void> {
    const pending = pendingNotation;
    if (!pending) return view.show(selected);
    report(STEP_LABELS.notation);
    pending.musicXml ??= download(pending.score).then((data) =>
      toMusicXml(new Uint8Array(data), options.webmscoreUrl ?? WEBMSCORE_URL),
    );
    const musicXml = await pending.musicXml.catch((error) => {
      pending.musicXml = undefined;
      throw error;
    });
    // Another score was opened, or another call was first.
    if (pending !== pendingNotation) return;
    pendingNotation = null;
    view.load(musicXml);
    report(readyMessage);
    if (!notation.classList.contains("mscz-player__inactive")) await view.show(selectedPart());
  }

  /** Draws the PDF of the selected part if wanted and available, else the notation. */
  async function showSheet(): Promise<void> {
    const selected = selectedPart();
    // Without the notation, parts without their own PDF show the full score.
    const sheet = sheetFor(selected) ?? (hasNotation ? undefined : sheetFor(null));
    pdfToggle.hidden = !sheets.length || !hasNotation;
    pdfCheckbox.disabled = !sheet;
    const active = !!sheet && (pdfCheckbox.checked || !hasNotation);
    pdfPane.classList.toggle("mscz-player__inactive", !active);
    notation.classList.toggle("mscz-player__inactive", active);
    if (!active) return showNotation(selected);
    view.hide();
    // Not awaited: browsers pause PDF drawing in background tabs, which must not stall loading.
    if (sheet !== shownSheet) void showPdf(sheet);
  }

  async function showPdf(sheet: PdfSheet): Promise<void> {
    shownSheet = sheet;
    try {
      await pdfView.show(sheet, tempos);
    } catch (error) {
      console.error(error);
      if (shownSheet !== sheet) return;
      pdfCheckbox.checked = false;
      shownSheet = undefined;
      report(`Could not show the PDF: ${error instanceof Error ? error.message : String(error)}`);
      showFromUser();
    }
  }

  function showFromUser(): void {
    showSheet().catch((error) => {
      console.error(error);
      report(`Could not draw the notation: ${error instanceof Error ? error.message : String(error)}`);
    });
  }

  function clearSheets(): void {
    sheets = [];
    shownSheet = undefined;
    pendingNotation = null;
    hasNotation = true;
    pdfView.clear();
    view.load(null);
    pdfToggle.hidden = true;
  }

  function setBusy(value: boolean): void {
    busy = value;
    for (const control of [fileInput, soundSelect, ownInput, ownRemove]) control.disabled = value;
  }

  /** Applies the selected sounds, and `own` if given (`null` removes it). */
  async function changeSounds(own?: File | null): Promise<void> {
    if (busy) return;
    setBusy(true);
    const previousOwn = synth.own;
    let name = ownName;
    try {
      if (own !== undefined) {
        synth.own = own && (await synth.readOwnSoundFont(await own.arrayBuffer()));
        name = own?.name ?? "";
      }
      if (patches) {
        mixer.pause();
        const state = await synth.soundsState(soundSelect.value);
        progress = new LoadProgress({
          score: 0,
          notation: 0,
          playback: 0,
          sounds: expectedSeconds(true, state).sounds || 1,
          drawing: 0,
        });
        progress.start("sounds");
        report(STEP_LABELS.sounds);
        await synth.useSounds(soundSelect.value, patches, (fraction) => progress?.setFraction(fraction));
        report(readyMessage);
      }
      soundsUrl = soundSelect.value;
      ownName = name;
    } catch (error) {
      console.error(error);
      synth.own = previousOwn;
      soundSelect.value = soundsUrl;
      report(`Could not load the sounds: ${error instanceof Error ? error.message : String(error)}`);
    } finally {
      ownRemove.hidden = !ownName;
      ownRemove.textContent = `${ownName} ×`;
      ownRemove.title = "Stop using this SoundFont";
      ownInput.value = "";
      progress = null;
      showProgress();
      setBusy(false);
    }
  }

  /** Must run during a user gesture so that the browser allows audio. */
  function unlockAudio(): void {
    if (mixer.context.state === "suspended") void mixer.context.resume();
  }

  async function open(source: File | ScoreExport, openOptions: { sheets?: PdfSheet[] } = {}): Promise<void> {
    if (destroyed) throw new Error("The player was destroyed");
    if (busy) throw new Error("Another score is still loading");
    setBusy(true);
    partSelect.disabled = true;
    partMix.reset();
    showMix();
    const exported = source instanceof File ? null : source;
    const midiName = exported && (exported.midi instanceof File ? exported.midi.name : exported.midi);
    const fileName =
      source instanceof File ? source.name : typeof midiName === "string" ? midiName.split("/").at(-1)! : "score";
    const fallbackTitle = exported?.title ?? decodeURIComponent(fileName).replace(/\.(mscz|midi?)$/i, "");
    try {
      // Empties the transport, so the previous score cannot be played while this one loads.
      await mixer.load([]);
      patches = null;
      clearSheets();
      const fullSheet = exported?.sheets.find((sheet) => sheet.part === undefined);
      if (exported && !fullSheet) throw new Error("The PDF and .mpos of the full score are missing");
      if (source instanceof File && !source.name.toLowerCase().endsWith(".mscz")) {
        throw new Error("Please choose a .mscz file");
      }
      const engineUrl = options.webmscoreUrl ?? WEBMSCORE_URL;
      const expected = expectedSeconds(engineWasLoaded(engineUrl), await synth.soundsState(soundSelect.value));
      progress = new LoadProgress(exported ? { ...expected, score: 0, notation: 0, playback: 0.5 } : expected);
      const step = (next: Step) => {
        progress?.start(next);
        report(STEP_LABELS[next]);
        showProgress();
      };

      let midi: PreparedMidi;
      let finishLoading: () => { signatures: string[]; marks: { measure: number; name: string }[] };
      let name = fallbackTitle;
      let partCount: number;
      if (source instanceof File) {
        const score = await convert(new Uint8Array(await source.arrayBuffer()), step, engineUrl);
        rememberEngine(engineUrl);
        midi = prepareMidi(score.midi.slice().buffer, score.partNames);
        const { marks, signatures, ...written } = readScore(score.musicXml);
        partCount = written.partCount;
        name = score.title || fallbackTitle;
        finishLoading = () => {
          measures = alignToTempos(score.measures, midi.tempos);
          view.load(score.musicXml);
          return { signatures, marks };
        };
      } else {
        step("playback");
        const [midiData, positions] = await Promise.all([download(exported!.midi), download(fullSheet!.positions)]);
        midi = prepareMidi(midiData, []);
        const { events } = readPositions(new TextDecoder().decode(positions));
        partCount = midi.partNames.length;
        finishLoading = () => {
          measures = alignToTempos(events, midi.tempos);
          hasNotation = exported!.score !== undefined;
          pendingNotation = hasNotation ? { score: exported!.score! } : null;
          return {
            signatures: signaturesByMeasure(midi.timeSignatures, measures),
            marks: marksByMeasure(midi.markers, measures),
          };
        };
      }

      const playback = await synth.load(midi, soundSelect.value, step, (fraction) => progress?.setFraction(fraction));
      if (destroyed) return;
      patches = midi.patches;
      soundsUrl = soundSelect.value;
      step("drawing");
      const { signatures, marks } = finishLoading();

      title.textContent = name;
      partSelect.replaceChildren(
        ...midi.partNames.slice(0, partCount).map((part, index) => new Option(part, String(index))),
        new Option("All parts", "all"),
      );
      tempos = midi.tempos;
      partNames = midi.partNames;
      sheets = exported?.sheets ?? openOptions.sheets ?? [];
      // Starts with the full score rather than converting the .mscz for a part without a PDF.
      if (exported && !sheetFor(0)) partSelect.value = "all";
      await showSheet();
      if (destroyed) return;
      mixer.loadSource(playback, name, {
        tempos: midi.tempos,
        timeSignatures: timeSignatureMap(signatures, measures, midi.tempos),
        markers: rehearsalMarkers(marks, measures),
      });
      mixer.setPlaybackRate(Number(tempo.value) / 100);
      partSelect.disabled = false;
      partMix.setPart(selectedPart());
      showMix();
      report(readyMessage);
      // So that the space bar starts playback.
      if (root.contains(document.activeElement)) root.focus({ preventScroll: true });
    } catch (error) {
      console.error(error);
      report(`Could not open ${fileName}: ${error instanceof Error ? error.message : String(error)}`);
      throw error;
    } finally {
      setBusy(false);
      progress = null;
      showProgress();
      fileInput.value = "";
    }
  }

  // Failures of `open` are already shown in the status line.
  const openFromUser = (files: File[]) => {
    unlockAudio();
    if (!files.length || busy) return;
    const soundFont = files.find((file) => /\.(sf2|sf3|dls)$/i.test(file.name));
    if (soundFont) {
      const others = files.filter((file) => file !== soundFont);
      void changeSounds(soundFont).then(() => openFromUser(others));
      return;
    }
    try {
      // A single file other than MIDI goes to `open` as it is, which reports anything but .mscz.
      const single = files.length === 1 && !/\.midi?$/i.test(files[0].name);
      const { source, sheets } = single ? { source: files[0], sheets: [] } : fromFiles(files);
      void open(source, { sheets }).catch(() => {});
    } catch (error) {
      report(error instanceof Error ? error.message : String(error));
      fileInput.value = "";
    }
  };

  fileInput.addEventListener("change", () => openFromUser([...(fileInput.files ?? [])]));
  soundSelect.addEventListener("change", () => void changeSounds());
  ownInput.addEventListener("change", () => {
    const file = ownInput.files?.[0];
    if (file) void changeSounds(file);
  });
  ownRemove.addEventListener("click", () => void changeSounds(null));
  root.addEventListener("pointerdown", unlockAudio);
  root.addEventListener("dragover", (event) => event.preventDefault());
  root.addEventListener("drop", (event) => {
    event.preventDefault();
    openFromUser([...(event.dataTransfer?.files ?? [])]);
  });
  tempo.addEventListener("input", () => (tempoValue.textContent = `${tempo.value}%`));
  tempo.addEventListener("change", () => mixer.setPlaybackRate(Number(tempo.value) / 100));
  partSelect.addEventListener("change", () => {
    partMix.setPart(selectedPart());
    showMix();
    showFromUser();
  });
  for (const button of mixButtons) {
    button.addEventListener("click", () => {
      partMix.setMode(button.value as MixMode);
      showMix();
    });
  }
  pdfCheckbox.addEventListener("change", showFromUser);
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
      pdfView.moveCursor(playTime, duration, follow.checked && playing);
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
      pdfView.destroy();
      unsubscribeMix();
      unmountControls();
      mixer.stop();
      synth.destroy();
      mixer.destroy();
      root.remove();
    },
  };
}
