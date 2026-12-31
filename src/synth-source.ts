import { BasicSoundBank, SoundBankLoader } from "spessasynth_core";
import { Sequencer, WorkletSynthesizer } from "spessasynth_lib";
import type { PlaybackSource } from "stemmixer.js";
import { choosePreset, describePatch, type Patch } from "../scripts/patches.mjs";
import type { PreparedMidi } from "./midi.ts";
import type { SoundsState, Step } from "./progress.ts";
import practiceWorklet from "./practice-worklet.js?raw";

interface LoopRange { start: number; end: number }
interface PracticeSource extends PlaybackSource {
  setLoop(loop: LoopRange | null): void;
}

/** A SoundFont of the user. Its instruments replace those of the selected sounds. */
export interface OwnSoundFont {
  id: string;
  data: ArrayBuffer;
  presets: Patch[];
}

interface Bank {
  id: string;
  read(onFraction: (fraction: number) => void): Promise<ArrayBuffer>;
}

/** MIDI synthesizer that StemMixer can play like a set of stems, one track per part. */
export class SynthSource {
  own: OwnSoundFont | null = null;
  private ownCount = 0;
  private banks = new Set<string>();
  private synth: WorkletSynthesizer | null = null;
  private setup: Promise<void> | null = null;
  private sequencer: Sequencer | null = null;
  private node: AudioWorkletNode | null = null;
  private context: AudioContext;
  private destroyed = false;
  private lifetime = new AbortController();
  private cancelLoad: (() => void) | null = null;

  private processorUrl: string;

  constructor(context: AudioContext, processorUrl: string) {
    this.context = context;
    this.processorUrl = processorUrl;
  }

  private openCache(): Promise<Cache | null> {
    return "caches" in window ? caches.open("mscz-player") : Promise.resolve(null);
  }

  /** How much work the next `load` has to do for the instrument sounds. */
  async soundsState(url: string): Promise<SoundsState> {
    const absolute = new URL(url, document.baseURI).href;
    if (this.banks.has(absolute)) return "ready";
    const cache = await this.openCache();
    const cached = absolute.endsWith("/")
      ? (await cache?.keys())?.some((request) => request.url.startsWith(absolute))
      : await cache?.match(absolute);
    return cached ? "cached" : "download";
  }

  private async fetchFile(url: string, onFraction: (fraction: number) => void): Promise<ArrayBuffer> {
    const cache = await this.openCache();
    const cached = await cache?.match(url);
    if (cached) {
      onFraction(1);
      return cached.arrayBuffer();
    }
    const response = await fetch(url, { signal: this.lifetime.signal });
    if (!response.ok) throw new Error(`Soundfont download failed (${response.status})`);
    const size = Number(response.headers.get("content-length"));
    let body = response.body;
    if (body && size) {
      let received = 0;
      body = body.pipeThrough(
        new TransformStream<Uint8Array<ArrayBuffer>, Uint8Array<ArrayBuffer>>({
          transform(chunk, controller) {
            received += chunk.byteLength;
            onFraction(Math.min(1, received / size));
            controller.enqueue(chunk);
          },
        }),
      );
    }
    const soundFont = await new Response(body).arrayBuffer();
    await cache?.put(url, new Response(soundFont));
    onFraction(1);
    return soundFont;
  }

  /** The files of a split SoundFont that play `patches`. */
  private async folderBanks(folder: string, patches: Patch[]): Promise<Bank[]> {
    const manifestUrl = `${folder}manifest.json`;
    const cache = await this.openCache();
    // Revalidated because it changes with the folder; the cached one still works offline.
    let response = await fetch(manifestUrl, { cache: "no-cache", signal: this.lifetime.signal }).catch(() => undefined);
    if (this.destroyed) throw new Error("The synthesizer was destroyed");
    if (response?.ok) await cache?.put(manifestUrl, response.clone());
    else response = await cache?.match(manifestUrl);
    if (!response) throw new Error(`No sounds found at ${manifestUrl}`);
    const { presets } = (await response.json()) as { presets: (Patch & { file: string })[] };

    const files = new Set<string>();
    const missing: string[] = [];
    for (const patch of patches) {
      const preset = choosePreset(patch, presets);
      if (preset) files.add(preset.file);
      else if (!this.own || !choosePreset(patch, this.own.presets)) missing.push(describePatch(patch));
    }
    if (missing.length) {
      throw new Error(`The sounds in ${folder} lack ${missing.join(", ")}. Add them with split-soundfont.mjs.`);
    }
    return [...files].map((file) => ({
      id: folder + file,
      read: (onFraction) => this.fetchFile(folder + file, onFraction),
    }));
  }

  /** Reads a `.sf2`, `.sf3` or `.dls` file to use as `own`. */
  async readOwnSoundFont(data: ArrayBuffer): Promise<OwnSoundFont> {
    await BasicSoundBank.ready;
    const presets = SoundBankLoader.fromArrayBuffer(data.slice(0)).presets.map((preset) => ({
      program: preset.program,
      bankMSB: preset.isGMGSDrum ? 0 : preset.bankMSB,
      bankLSB: preset.isGMGSDrum ? 0 : preset.bankLSB,
      drum: preset.isGMGSDrum,
    }));
    return { id: `own:${++this.ownCount}`, data, presets };
  }

  /**
   * Gives the synth the instruments for `patches`, from `own` and the SoundFont file or split folder
   * (ending in `/`) at `url`. Nothing changes if a download fails.
   */
  async useSounds(url: string, patches: Patch[], onFraction: (fraction: number) => void): Promise<void> {
    const manager = this.synth!.soundBankManager;
    const absolute = new URL(url, document.baseURI).href;
    const banks = absolute.endsWith("/")
      ? await this.folderBanks(absolute, patches)
      : [{ id: absolute, read: (report: (fraction: number) => void) => this.fetchFile(absolute, report) }];
    const added = banks.filter((bank) => !this.banks.has(bank.id));
    const fractions = added.map(() => 0);
    const data = await Promise.all(
      added.map((bank, index) =>
        bank.read((fraction) => {
          fractions[index] = fraction;
          onFraction(fractions.reduce((sum, value) => sum + value, 0) / fractions.length);
        }),
      ),
    );
    if (this.destroyed) throw new Error("The synthesizer was destroyed");
    if (this.own && !this.banks.has(this.own.id)) {
      added.push({ id: this.own.id, read: async () => new ArrayBuffer(0) });
      data.push(this.own.data.slice(0));
    }
    for (const [index, bank] of added.entries()) {
      await manager.addSoundBank(data[index], bank.id);
      this.banks.add(bank.id);
    }
    const order = [...(this.own ? [this.own.id] : []), ...banks.map((bank) => bank.id)];
    // The synth cannot delete its last bank.
    if (!order.length) return;
    for (const id of this.banks) {
      if (order.includes(id)) continue;
      await manager.deleteSoundBank(id);
      this.banks.delete(id);
    }
    manager.priorityOrder = order;
  }

  private async createSynth(): Promise<void> {
    const url = URL.createObjectURL(new Blob([practiceWorklet], { type: "text/javascript" }));
    try {
      await this.context.audioWorklet.addModule(url);
      await this.context.audioWorklet.addModule(this.processorUrl);
    } finally {
      URL.revokeObjectURL(url);
    }
    if (this.destroyed) throw new Error("The synthesizer was destroyed");
    const synth = new WorkletSynthesizer(this.context, {
      audioNodeCreators: {
        worklet: (context, name, options) => {
          const node = new AudioWorkletNode(context, name, options);
          this.node = node;
          return node;
        },
      },
    });
    this.synth = synth;
    synth.connect(this.context.destination);
    await synth.isReady;
    if (this.destroyed) throw new Error("The synthesizer was destroyed");
  }

  /** Stop the mixer before loading; the returned source replaces any earlier one. */
  async load(
    midi: PreparedMidi,
    soundsUrl: string,
    onStep: (step: Step) => void,
    onFraction: (fraction: number) => void,
  ): Promise<PracticeSource> {
    if (this.destroyed) throw new Error("The synthesizer was destroyed");
    onStep("sounds");
    this.setup ??= this.createSynth().catch((error) => {
      this.setup = null;
      throw error;
    });
    await this.setup;
    if (this.destroyed) throw new Error("The synthesizer was destroyed");
    await this.useSounds(soundsUrl, midi.patches, onFraction);
    if (this.destroyed) throw new Error("The synthesizer was destroyed");
    const synth = this.synth!;
    for (let count = synth.midiChannels.length; count < midi.channelCount; count++) synth.addNewChannel();

    if (!this.sequencer) {
      this.sequencer = new Sequencer(synth, { skipToFirstNoteOn: false });
      this.sequencer.loopCount = 0;
    }
    const sequencer = this.sequencer;
    const loaded = new Promise<void>((resolve, reject) => {
      const finish = (error?: Error) => {
        sequencer.eventHandler.removeEvent("songChange", "load");
        sequencer.eventHandler.removeEvent("midiError", "load");
        this.cancelLoad = null;
        if (error) reject(error);
        else resolve();
      };
      this.cancelLoad = () => finish(new Error("The synthesizer was destroyed"));
      sequencer.eventHandler.addEvent("songChange", "load", () => finish());
      sequencer.eventHandler.addEvent("midiError", "load", (error) => finish(error));
    });
    sequencer.loadNewSongList([{ binary: midi.binary }]);
    await loaded;
    sequencer.pause();

    const setChannels = (part: number, parameter: "isMuted" | "gain" | "pan", value: boolean | number) => {
      for (const channel of midi.channels[part]) synth.midiChannels[channel]?.setSystemParameter(parameter, value);
    };
    return {
      duration: sequencer.duration,
      trackNames: midi.partNames,
      start: (offset, when, rate) => {
        this.node?.port.postMessage({ type: "practiceTransport", data: { action: "start", offset, when, rate } });
      },
      stop: () => {
        this.node?.port.postMessage({ type: "practiceTransport", data: { action: "stop" } });
      },
      setLoop: (loop) => this.node?.port.postMessage({ type: "practiceTransport", data: { action: "loop", loop } }),
      setTrackGain: (part, gain) => {
        setChannels(part, "isMuted", gain === 0);
        setChannels(part, "gain", gain);
      },
      setTrackPan: (part, pan) => setChannels(part, "pan", pan),
    };
  }

  destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    this.lifetime.abort();
    this.cancelLoad?.();
    this.node?.port.postMessage({ type: "practiceTransport", data: { action: "stop" } });
    this.synth?.destroy();
    this.synth = null;
    this.node = null;
  }
}
