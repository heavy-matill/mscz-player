// This adapter targets the pinned spessasynth_lib 4.4.13 worklet.
const LOOK_BEHIND = 0.005;

export class PracticeClock {
  constructor(core, sampleRate) {
    this.core = core;
    this.sampleRate = sampleRate;
    this.loop = null;
    this.pending = null;
    this.active = null;
    this.firstFrame = false;
  }

  message(command) {
    const sequencer = this.core.sequencers[0];
    if (command.action === "loop") {
      this.loop = command.loop;
    } else if (command.action === "stop") {
      this.pending = this.active = null;
      sequencer?.pause();
    } else if (command.action === "start") {
      this.pending = command;
      this.active = null;
      sequencer?.pause();
    }
  }

  positionAt(time, transport) {
    let position = transport.offset + Math.max(0, time - transport.when) * transport.rate;
    const loop = transport.loop;
    if (loop && position >= loop.end - 1e-9) {
      position = loop.start + Math.max(0, position - loop.end) % (loop.end - loop.start);
    }
    return position;
  }

  nextBoundary(time, transport) {
    const loop = transport.loop;
    if (!loop) return Infinity;
    const first = transport.when + (loop.end - transport.offset) / transport.rate;
    const length = (loop.end - loop.start) / transport.rate;
    return time < first ? first : first + (Math.floor((time - first) / length) + 1) * length;
  }

  seek(time, transport, position = this.positionAt(time, transport)) {
    const seq = this.core.sequencers[0];
    seq.playbackRate = transport.rate;
    // Account for MIDI positions rounded just before the written measure boundary.
    seq.currentTime = Math.max(0, position - LOOK_BEHIND);
    seq.play();
    // The sequencer's paused seek advances to its next event; retain the requested clock phase.
    seq.absoluteStartTime = time - position / transport.rate;
    this.firstFrame = true;
  }

  process(outputs, render) {
    const length = outputs[0][0].length;
    let offset = 0;
    while (offset < length) {
      const now = this.core.synthesizer.currentTime;
      const tolerance = 0.25 / this.sampleRate;
      if (this.pending && now + tolerance >= this.pending.when) {
        this.active = { ...this.pending, loop: this.loop };
        this.pending = null;
        if (!this.active.loop && this.positionAt(now, this.active) >= this.core.sequencers[0].duration) {
          this.active = null;
        } else {
          this.seek(now, this.active);
          this.active.boundary = this.nextBoundary(now + tolerance, this.active);
        }
      }
      if (this.active && now + tolerance >= this.active.boundary) {
        const { loop, rate, boundary } = this.active;
        const elapsed = Math.max(0, now - boundary) * rate;
        const position = loop.start + elapsed % (loop.end - loop.start);
        this.seek(now, this.active, position);
        this.active.boundary = this.nextBoundary(now + tolerance, this.active);
      }
      const next = this.pending?.when ?? this.active?.boundary ?? Infinity;
      const until = Math.ceil((next - now) * this.sampleRate - 1e-6);
      let frames = Math.min(length - offset, Math.max(1, until));
      if (this.firstFrame) {
        frames = 1;
        this.firstFrame = false;
      }
      if (offset === 0 && frames === length) return render(outputs);
      const slices = outputs.map((channels) => channels.map((channel) => channel.subarray(offset, offset + frames)));
      if (!render(slices)) return false;
      offset += frames;
    }
    return true;
  }
}

if (typeof registerProcessor === "function") {
  const register = globalThis.registerProcessor;
  globalThis.registerProcessor = (name, Processor) => {
    if (name !== "spessasynth-worklet-processor") return register(name, Processor);
    globalThis.registerProcessor = register;
    register(name, class extends Processor {
      constructor(options) {
        super(options);
        this.practice = new PracticeClock(this.core, sampleRate);
        const handle = this.core.handleMessage.bind(this.core);
        this.core.handleMessage = (message) => {
          if (message.type === "practiceTransport") this.practice.message(message.data);
          else handle(message);
        };
      }

      process(inputs, outputs) {
        return this.practice.process(outputs, (slices) => super.process(inputs, slices));
      }
    });
  };
}
