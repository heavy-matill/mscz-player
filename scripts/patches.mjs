// Shared by split-soundfont.mjs and the player, so that both pick the same instruments.

/** The instruments a MIDI file (a spessasynth `BasicMIDI`) plays notes with. */
export function usedPatches(midi) {
  const events = midi.tracks.flatMap((track) => {
    let port = 0;
    return track.events.map((event) => {
      if (event.statusByte === 0x21) port = event.data[0];
      return { event, port };
    });
  });
  // The program of a channel can be set on another track, e.g. of the other piano staff.
  events.sort((a, b) => a.event.ticks - b.event.ticks);
  const channels = new Map();
  const patches = new Map();
  for (const { event, port } of events) {
    const status = event.statusByte;
    if (status < 0x80 || status >= 0xf0) continue;
    const key = `${port}:${status & 0x0f}`;
    let channel = channels.get(key);
    if (!channel) channels.set(key, (channel = { program: 0, bankMSB: 0, bankLSB: 0 }));
    const kind = status & 0xf0;
    if (kind === 0xc0) channel.program = event.data[0];
    else if (kind === 0xb0 && event.data[0] === 0) channel.bankMSB = event.data[1];
    else if (kind === 0xb0 && event.data[0] === 32) channel.bankLSB = event.data[1];
    else if (kind === 0x90 && event.data[1] > 0) {
      const patch = { ...channel, drum: (status & 0x0f) === 9 };
      // Drum channels select their kit by program only.
      if (patch.drum) patch.bankMSB = patch.bankLSB = 0;
      patches.set(`${patch.drum}:${patch.program}:${patch.bankMSB}:${patch.bankLSB}`, patch);
    }
  }
  return [...patches.values()];
}

/** The entry of `presets` to play `patch` with, or `undefined` if none fits. */
export function choosePreset(patch, presets) {
  const kind = presets.filter((preset) => preset.drum === patch.drum);
  const program = kind.filter((preset) => preset.program === patch.program);
  const bank = (msb, lsb) => program.find((preset) => preset.bankMSB === msb && preset.bankLSB === lsb);
  return (
    bank(patch.bankMSB, patch.bankLSB) ??
    bank(0, 0) ??
    program[0] ??
    // Any missing drum kit can be replaced by the standard kit.
    (patch.drum ? kind.find((preset) => preset.program === 0) : undefined)
  );
}

export function describePatch(patch) {
  return patch.drum ? `drum kit ${patch.program}` : `program ${patch.program}`;
}
