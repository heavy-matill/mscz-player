# MSCZ Player

Shows and plays MuseScore scores in the browser, without server-side conversion. There are two ways
to open a score:

| | [`.mscz` file](#use-it-in-your-page) | [MuseScore exports](#open-musescore-exports) |
| --- | --- | --- |
| Needs | only the score | MIDI, and a PDF with `.mpos` bar positions |
| Sheets | [drawn in the browser](#how-a-mscz-file-is-drawn) (or your [PDF sheets](#pdf-sheets)) | your PDFs, as MuseScore drew them |
| Downloads webmscore (about 7 MB, 17 MB unpacked) | yes | only for the optional notation view |
| [Loading time](#loading-time), first visit / later | about 12 s / 7 s | about 3 s / 1 s, sheet after 4 s / 2 s |

### How a `.mscz` file is drawn

The sheets take a detour, as the browser cannot draw a `.mscz` file directly:

1. [webmscore](https://github.com/LibreScore/webmscore), MuseScore's engine compiled to WebAssembly,
   opens the file and exports it as MusicXML. In the same pass it provides the MIDI for playback and
   the timeline of the bars.
2. [OpenSheetMusicDisplay](https://opensheetmusicdisplay.org/) (OSMD) draws the MusicXML.

So the notation is OSMD's own engraving: layout, line breaks and some details differ from MuseScore,
and what MusicXML or OSMD do not support is missing.

webmscore is also based on **MuseScore 4.0** (webmscore 1.2.1). Files saved with newer versions
open, but whatever was added to MuseScore since then may be missing or differ, both in the notation
and in the playback, as both come from webmscore.

[PDF sheets](#pdf-sheets) replace only the
drawing; the `.mscz` is still converted for playback. To see exactly MuseScore's sheets and skip
webmscore with its limitations, use [MuseScore exports](#open-musescore-exports), made with your own
MuseScore version.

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
`webmscore` (about 17 MB), the [instrument sounds](#instrument-sounds) and the synthesizer's audio
worklet are loaded from public CDNs, so it needs an internet connection. To host them yourself, pass
`webmscoreUrl`, `sounds` and `processorUrl` to `mountMsczPlayer`.

The synthesizer's transport runs on the audio worklet clock, including passage repetitions. It
uses the pinned spessasynth_lib 4.4.13 processor; `processorUrl` must point to that version. A
Content Security Policy must also allow a `blob:` audio-worklet module for the transport adapter.
The passage controls require a StemMixer release with `setLoop`; the currently published 1.0.0
does not provide them. Once that release is published, update the dependency and lockfile before
releasing this player. Loop boundaries follow the audio clock; MIDI events retain the synth's
render-block timing. Each repetition resets notes and restores MIDI controller state. A 5 ms
look-behind catches notes rounded just before a selected measure boundary.

Without your own audio gesture (a click or key press), browsers keep audio off until the user
presses Play.

## Open MuseScore exports

Export a score once with MuseScore, and the player starts without converting anything:

```ts
await player.open({
  title: "My Song",
  midi: "/song.mid",
  sheets: [
    { pdf: "/song.pdf", positions: "/song.mpos" }, // full score, required
    { part: "Alto Saxophone", pdf: "/song-alto.pdf", positions: "/song-alto.mpos" },
  ],
  score: "/song.mscz", // optional: adds the notation view
});
```

`midi`, `pdf`, `positions` and `score` are URLs or `File`s. Parts without a PDF show the full score,
or the notation if `score` is given.

In the player itself, **Open score** (or drag and drop) takes all the files at once. They are matched
by name: `My Song.mid`, `My Song.pdf`, `My Song.mpos`, then `My Song - Alto Saxophone.pdf` and
`.mpos` for each part (`My Song-Alto Saxophone.pdf`, as MuseScore's export dialog names it, works
too).

### Creating the files

You need **MuseScore 4.5 or newer**: earlier versions do not write rehearsal marks into MIDI files
([musescore/MuseScore#26196](https://github.com/musescore/MuseScore/pull/26196)), so the timeline
would have no markers.

All files of a score and its parts at once, with [Node.js](https://nodejs.org) 18 or newer:

```bash
node node_modules/mscz-player/scripts/export-score.mjs "My Song.mscz" exports
# in a clone of this repository: node scripts/export-score.mjs ...
```

If MuseScore is not installed in the default place, set the `MUSESCORE` environment variable to its
executable.

Or run MuseScore yourself. On Windows the program is
`"C:\Program Files\MuseScore 4\bin\MuseScore4.exe"` (in PowerShell, put `&` before it), on macOS
`"/Applications/MuseScore 4.app/Contents/MacOS/mscore"`, on Linux `mscore` or the AppImage.

```bash
MuseScore4 -o "My Song.mid" "My Song.mscz"
MuseScore4 -o "My Song.pdf" "My Song.mscz"
MuseScore4 -r 1200 -o "My Song.mpos" "My Song.mscz"   # the player expects this resolution
```

- The MIDI file holds the sound, tempos, time signatures and rehearsal marks of all parts. Keep
  MuseScore's "Expand repeats" MIDI export setting on (the default).
- These commands export the full score only. For the parts, `--score-parts -o parts.json` writes each
  part as a base64 encoded `.mscz`, which is then exported to PDF and `.mpos` like the score. The
  script above does that. `.mpos` files are only available from the command line.
- Export PDF, `.mpos` and MIDI from the same version of the score. PDFs whose pages were rearranged
  afterwards do not match their positions.

## Instrument sounds

The player offers two sets of sounds under **Sound**:

| Sound | Default source | Download |
| --- | --- | --- |
| GeneralUser GS (selected) | the whole SoundFont, from GitHub | 8.4 MB |
| MS Basic, the sounds of MuseScore | one file per instrument, from the [public demo](#public-demo) | only what the score plays, e.g. 1.8 MB for "Orange Hour" |

### Own samples

In the player, **Own SoundFont** (or dropping the file on it) takes a `.sf2`, `.sf3` or `.dls` file
from your computer. Its instruments replace those of the selected sound; everything it does not
contain still comes from there. So a file with just a good saxophone works too. It must use the
General MIDI program numbers (e.g. 65 for alto saxophone, 0 in bank 128 for the standard drum kit).
The file stays in the browser and is not remembered after a reload.

### Host only the instruments you need

Split a SoundFont into one file per instrument and upload the folder to your website. The player then
downloads just the instruments of the opened score, and keeps them in the browser.

```bash
# only the instruments of these songs (MIDI files, or folders containing them)
npx mscz-split-soundfont msbasic public/sounds/ms-basic "My Song.mid" exports
# in a clone of this repository: node scripts/split-soundfont.mjs ...
```

```ts
mountMsczPlayer(element, {
  // The first one is selected. A URL ending in "/" is a split folder, anything else a SoundFont file.
  sounds: [{ name: "MS Basic", url: "/sounds/ms-basic/" }],
});
```

- The first argument is `msbasic`, `generaluser`, or the path or URL of your own SoundFont.
- MIDI files are the [MuseScore exports](#creating-the-files); for `.mscz` files, export them once with
  `MuseScore4 -o "My Song.mid" "My Song.mscz"`. Pass **all** your songs at once: each run replaces
  the folder's instruments. Without any MIDI file, all instruments are written (GeneralUser GS:
  44 MB, MS Basic: 280 MB, as instruments can no longer share samples).
- `--add` keeps the other instruments of the folder. This mixes better samples into a set:

  ```bash
  npx mscz-split-soundfont msbasic public/sounds/mine exports
  npx mscz-split-soundfont my-saxophones.sf2 public/sounds/mine --add exports
  ```

- Upload the whole folder. `manifest.json` lists the files; their names change with their content, so
  they can be cached forever. A folder on another origin needs a CORS rule for your site.
- If a score needs an instrument the folder lacks, the player says which one.
- Keep the `LICENSE-*.txt` file next to the sounds: MS Basic is MIT licensed, GeneralUser GS has
  [its own licence](https://schristiancollins.com/generaluser.php). Check the licence of other samples
  before publishing them.

| "Orange Hour" (6 wind instruments and drums) | GeneralUser GS | MS Basic |
| --- | --- | --- |
| Whole SoundFont | 8.4 MB | 51 MB |
| Only its instruments | 1.2 MB | 1.8 MB |

## Loading time

Measured with the example "Orange Hour" (7 parts, 3:19), in seconds from opening the score:

| | `.mscz` file | MuseScore exports |
| --- | --- | --- |
| First visit: ready to play | 12.3 | 3.3 |
| First visit: sheet visible | 12.3 | 4.2 |
| Later visit: ready to play | 7.1 | 1.1 |
| Later visit: sheet visible | 7.2 | 1.9 |
| Downloaded on the first visit | 16.2 MB | 9.4 MB |

- Most of the difference is converting the `.mscz`: in the first run, reading the score alone took
  about 9 s on the first visit (including the webmscore download) and 3.5 s later. The conversion is
  repeated every time a score is opened.
- The soundfont (8.4 MB) is the largest download of both options. It is kept in the browser afterwards.
  These times were measured with the whole file; a [split folder](#instrument-sounds) needs 1.2 MB instead.
- With the exports, turning **PDF sheets** off for the first time took another 8.7 s, to download
  webmscore and the notation renderer, convert the `.mscz` and draw it.

Medians of three runs of the production build in headless Edge on a Windows PC, each starting with
an empty browser profile; a later visit is a page reload. webmscore, the soundfont and the workers
came from their CDNs, but the app and the score files from the same PC, so a hosted score adds their
download (0.2 MB here for the exports). Times depend on the computer, the connection and the score.

## Server storage

The exports are extra files next to (or instead of) the `.mscz`. For "Orange Hour" with 7 parts:

| Files | Size | Compared with the `.mscz` |
| --- | --- | --- |
| `.mscz` | 373 kB | |
| MIDI (one for all parts) | 112 kB | +30% |
| `.mpos` (full score and 7 parts, 9–11 kB each) | 83 kB | +22% |
| **MIDI and `.mpos`** | **196 kB** | **+52%** |
| PDF (full score and 7 parts) | 556 kB | +149% |
| MIDI, `.mpos` and PDF | 752 kB | +202% |

Keeping the `.mscz` for the notation view, everything together takes 1.1 MB, three times the `.mscz`
alone. Without it, the exports take twice as much as the `.mscz`. MIDI and `.mpos` compress well: a
server which sends them gzip compressed transfers only 15 kB for both.

## PDF sheets

With a `.mscz` file, the notation can also be replaced by your own PDFs, with the same cursor and
click-to-jump:

```ts
await player.open(file, {
  sheets: [
    { pdf: "/song.pdf", positions: "/song.mpos" }, // full score
    { part: "Alto Saxophone", pdf: "/song-alto.pdf", positions: "/song-alto.mpos" },
  ],
});
```

`part` is the name listed under **Show**, or a piece of it that only one part contains; **PDF sheets**
switches between the PDF and the notation. PDFs are drawn with
[PDF.js](https://mozilla.github.io/pdf.js/), whose worker is loaded from a CDN (`pdfWorkerUrl`).

## Run the demo

```bash
npm install
npm run sounds   # optional: per-instrument sound files, as in the public demo (325 MB)
npm run dev
```

Open the printed address and choose or drop your files. They stay in the browser. **Load example**
opens the MuseScore exports of "Orange Hour" (composed by Mathias Illian for Atmungsaktiv) in
`public/examples`. The score and sheets are not part of the npm package and the licence below does
not cover them.

## Public demo

[The workflow](.github/workflows/demo.yml) tests and builds every push and pull request. Pushes to
`master` also publish the demo, including the example score, to GitHub Pages at
<https://heavy-matill.github.io/mscz-player/>. This needs **Settings → Pages → Source** set to
**GitHub Actions** once.

## How it works

| Step | Tool |
| --- | --- |
| `.mscz` to MusicXML, MIDI and measure timeline (not needed for exports) | [webmscore](https://github.com/LibreScore/webmscore), in a Web Worker |
| Notation | [OpenSheetMusicDisplay](https://opensheetmusicdisplay.org/) (free version) |
| Sound | [spessasynth_lib](https://github.com/spessasus/spessasynth_lib) with [a SoundFont](#instrument-sounds) |
| Transport, timeline, mixer, metronome, count-in | [StemMixer.js](https://github.com/heavy-matill/StemMixer.js), fed by `src/synth-source.ts` |

Rehearsal marks show as markers on the timeline. The mix button next to the timeline opens volume,
pan, mute and solo per part. The two-bar count-in applies while the metronome is on.

The toggle next to **Show** mixes for practising the shown part: **Play along** mutes it, **Solo**
mutes all others, and **Custom** uses your own mute and solo switches, which are kept meanwhile.
Changing one of these switches in the other modes turns the mix into **Custom**. With **All parts**
shown, the mix is always **Custom**.

While a score loads, a progress bar shows the estimated percentage.

With Firebase Storage or another host on a different origin, it needs a CORS rule for your site.

## Limits

- webmscore is based on MuseScore 4.0. Files from newer versions open, but newer notation features may be lost.
- Notation is drawn by OSMD, so it does not look exactly like MuseScore.
- Sounds differ from MuseScore's own playback, even with MS Basic. Muse Sounds cannot be used.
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
