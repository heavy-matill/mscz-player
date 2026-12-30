import { Sequencer, WorkletSynthesizer } from "spessasynth_lib";
import type { PlaybackSource } from "stemmixer.js";
import type { PreparedMidi } from "./midi.ts";
import type { SoundsState, Step } from "./progress.ts";

/**
 * Seconds to seek ahead of the requested time. The sequencer drops notes before the seek target, and
 * MIDI timing rounds to slightly earlier than the measure positions, e.g. 0.3 ms after a few minutes.
 */
const SEEK_MARGIN = 0.005;

/** MIDI synthesizer that StemMixer can play like a set of stems, one track per part. */
export class SynthSource {
  private synth: WorkletSynthesizer | null = null;
  private setup: Promise<void> | null = null;
  private sequencer: Sequencer | null = null;
  private startTimer: number | null = null;
  private context: AudioContext;

  private urls: { soundfontUrl: string; processorUrl: string };

  constructor(context: AudioContext, urls: { soundfontUrl: string; processorUrl: string }) {
    this.context = context;
    this.urls = urls;
  }

  private openCache(): Promise<Cache | null> {
    return "caches" in window ? caches.open("mscz-player") : Promise.resolve(null);
  }

  /** How much work the next `load` has to do for the instrument sounds. */
  async soundsState(): Promise<SoundsState> {
    if (this.synth) return "ready";
    const cache = await this.openCache();
    return (await cache?.match(this.urls.soundfontUrl)) ? "cached" : "download";
  }

  private async downloadSoundFont(cache: Cache | null, onFraction: (fraction: number) => void): Promise<ArrayBuffer> {
    const response = await fetch(this.urls.soundfontUrl);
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
    await cache?.put(this.urls.soundfontUrl, new Response(soundFont));
    return soundFont;
  }

  private async createSynth(onStep: (step: Step) => void, onFraction: (fraction: number) => void): Promise<void> {
    onStep("sounds");
    const cache = await this.openCache();
    const { soundfontUrl, processorUrl } = this.urls;
    const cached = await cache?.match(soundfontUrl);
    const soundFont = cached ? await cached.arrayBuffer() : await this.downloadSoundFont(cache, onFraction);
    await this.context.audioWorklet.addModule(processorUrl);
    const synth = new WorkletSynthesizer(this.context);
    synth.connect(this.context.destination);
    await synth.soundBankManager.addSoundBank(soundFont, "main");
    await synth.isReady;
    this.synth = synth;
  }

  /** Stop the mixer before loading; the returned source replaces any earlier one. */
  async load(
    midi: PreparedMidi,
    onStep: (step: Step) => void,
    onFraction: (fraction: number) => void,
  ): Promise<PlaybackSource> {
    this.setup ??= this.createSynth(onStep, onFraction).catch((error) => {
      this.setup = null;
      throw error;
    });
    await this.setup;
    const synth = this.synth!;
    for (let count = synth.midiChannels.length; count < midi.channelCount; count++) synth.addNewChannel();

    if (!this.sequencer) {
      this.sequencer = new Sequencer(synth, { skipToFirstNoteOn: false });
      this.sequencer.loopCount = 0;
    }
    const sequencer = this.sequencer;
    const loaded = new Promise<void>((resolve) =>
      sequencer.eventHandler.addEvent("songChange", "load", () => resolve()),
    );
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
        this.cancelStart();
        sequencer.playbackRate = rate;
        this.startTimer = window.setTimeout(() => {
          // Catch up if the timer fired late, e.g. in a background tab.
          const late = Math.max(0, this.context.currentTime - when) * rate;
          sequencer.currentTime = Math.max(0, offset + late - SEEK_MARGIN);
          sequencer.play();
        }, Math.max(0, when - this.context.currentTime) * 1000);
      },
      stop: () => {
        this.cancelStart();
        sequencer.pause();
      },
      setTrackGain: (part, gain) => {
        setChannels(part, "isMuted", gain === 0);
        setChannels(part, "gain", gain);
      },
      setTrackPan: (part, pan) => setChannels(part, "pan", pan),
    };
  }

  private cancelStart(): void {
    if (this.startTimer !== null) window.clearTimeout(this.startTimer);
    this.startTimer = null;
  }
}
