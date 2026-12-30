import { Sequencer, WorkletSynthesizer } from "spessasynth_lib";
import processorUrl from "spessasynth_lib/dist/spessasynth_processor.min.js?url";
import type { PlaybackSource } from "stemmixer.js/src/audio-mixer";
import { SOUNDFONT_URL } from "./config.ts";
import type { PreparedMidi } from "./midi.ts";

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

  constructor(context: AudioContext) {
    this.context = context;
  }

  private async createSynth(onStep: (step: string) => void): Promise<void> {
    onStep("Loading instrument sounds (8 MB, first time only)…");
    const cache = "caches" in window ? await caches.open("mscz-player") : null;
    let response = await cache?.match(SOUNDFONT_URL);
    if (!response) {
      response = await fetch(SOUNDFONT_URL);
      if (!response.ok) throw new Error(`Soundfont download failed (${response.status})`);
      await cache?.put(SOUNDFONT_URL, response.clone());
    }
    const soundFont = await response.arrayBuffer();
    await this.context.audioWorklet.addModule(processorUrl);
    const synth = new WorkletSynthesizer(this.context);
    synth.connect(this.context.destination);
    await synth.soundBankManager.addSoundBank(soundFont, "main");
    await synth.isReady;
    this.synth = synth;
  }

  /** Stop the mixer before loading; the returned source replaces any earlier one. */
  async load(midi: PreparedMidi, onStep: (step: string) => void): Promise<PlaybackSource> {
    this.setup ??= this.createSynth(onStep).catch((error) => {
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
