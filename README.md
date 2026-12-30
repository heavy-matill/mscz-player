# MSCZ Player

Shows and plays MuseScore `.mscz` files in the browser. No server-side conversion and no derived files.

## Use it in your page

```bash
npm install mscz-player
```

```ts
import { mountMsczPlayer } from "mscz-player";
import "mscz-player/styles.css";

const player = mountMsczPlayer(document.getElementById("player")!); // the element sets the size

// Optional: open a hosted score instead of letting the user choose one.
const response = await fetch("/scores/song.mscz");
await player.open(new File([await response.blob()], "song.mscz"));

// Later: player.destroy();
```

The package is ESM-only, runs in the browser and is meant to be used with a bundler such as Vite.
`webmscore` (about 17 MB), the soundfont (8 MB) and the synthesizer's audio worklet are loaded from
public CDNs, so it needs an internet connection. To host them yourself, pass `webmscoreUrl`,
`soundfontUrl` and `processorUrl` to `mountMsczPlayer`.

Without your own audio gesture (a click or key press), browsers keep audio off until the user
presses Play.

## Run the demo

```bash
npm install
npm run dev
```

Open the printed address and choose or drop a `.mscz` file. The file stays in the browser.
**Load example** opens `public/examples/Orange Hour.mscz` (composed by
Mathias Illian for Atmungsaktiv). The score is not part of the npm package and the licence below
does not cover it.

## Public demo

[The workflow](.github/workflows/demo.yml) tests and builds every push and pull request. Pushes to
`master` also publish the demo, including the example score, to GitHub Pages at
<https://heavy-matill.github.io/mscz-player/>. This needs **Settings → Pages → Source** set to
**GitHub Actions** once.

## How it works

| Step | Tool |
| --- | --- |
| `.mscz` to MusicXML, MIDI and measure timeline | [webmscore](https://github.com/LibreScore/webmscore), in a Web Worker |
| Notation | [OpenSheetMusicDisplay](https://opensheetmusicdisplay.org/) (free version) |
| Sound | [spessasynth_lib](https://github.com/spessasus/spessasynth_lib) with the GeneralUser GS soundfont |
| Transport, timeline, mixer, metronome, count-in | [StemMixer.js](https://github.com/heavy-matill/StemMixer.js), fed by `src/synth-source.ts` |

Rehearsal marks show as markers on the timeline. The mix button next to the timeline opens volume,
pan, mute and solo per part. The two-bar count-in applies while the metronome is on.

While a score loads, a progress bar shows the estimated percentage.

With Firebase Storage or another host on a different origin, it needs a CORS rule for your site.

## Limits

- webmscore is based on MuseScore 4.0. Files from newer versions open, but newer notation features may be lost.
- Notation is drawn by OSMD, so it does not look exactly like MuseScore.
- Sounds differ from MuseScore's own playback.
- Anyone who can download a `.mscz` file has the whole editable score.

## Commands

```bash
npm test
npm run build      # demo app, into dist/
npm run build:lib  # npm package, into lib/
```

## Licence

[GPL-3.0-or-later](LICENSE), because it is built on the GPL-licensed webmscore. Pages that include
this player have to comply with the GPL.
