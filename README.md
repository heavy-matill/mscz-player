# MSCZ Player

Shows and plays MuseScore `.mscz` files in the browser. No server-side conversion and no derived files.

`npm install` fetches [StemMixer.js](https://github.com/heavy-matill/StemMixer.js) from its `master`
branch on GitHub. Run `npm update stemmixer.js` to pick up newer commits.

```powershell
npm install
npm run dev
```

Open the printed address and choose or drop a `.mscz` file. The file stays in the browser.
**Load example** opens `public/examples/Orange Hour.mscz` (composed by
Mathias Illian for Atmungsaktiv).

## How it works

| Step | Tool |
| --- | --- |
| `.mscz` to MusicXML, MIDI and measure timeline | [webmscore](https://github.com/LibreScore/webmscore), in a Web Worker |
| Notation | [OpenSheetMusicDisplay](https://opensheetmusicdisplay.org/) (free version) |
| Sound | [spessasynth_lib](https://github.com/spessasus/spessasynth_lib) with the GeneralUser GS soundfont |
| Transport, timeline, mixer, metronome, count-in | [StemMixer.js](https://github.com/heavy-matill/StemMixer.js), fed by `src/synth-source.ts` |

Rehearsal marks show as markers on the timeline. The mix button next to the timeline opens volume,
pan, mute and solo per part. The two-bar count-in applies while the metronome is on.

webmscore (about 17 MB) and the soundfont (8 MB) are loaded from public CDNs, see `src/config.ts`.
The app therefore needs an internet connection.

## Using it with hosted scores

Replace the file input with a download of the `.mscz` bytes and pass them to the same code.
With Firebase Storage, the bucket needs a CORS rule for your site.

## Limits

- webmscore is based on MuseScore 4.0. Files from newer versions open, but newer notation features may be lost.
- Notation is drawn by OSMD, so it does not look exactly like MuseScore.
- Sounds differ from MuseScore's own playback.
- webmscore is GPL licensed. Check what that means before you publish the app for others.
- Anyone who can download a `.mscz` file has the whole editable score.

## Commands

```powershell
npm test
npm run build
```
