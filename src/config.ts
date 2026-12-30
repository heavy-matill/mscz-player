// Both are loaded from public CDNs, so the only files you host yourself are the .mscz scores.
export const WEBMSCORE_URL = "https://cdn.jsdelivr.net/npm/webmscore@1.2.1/webmscore.cdn.mjs";
// The version must match the spessasynth_lib dependency in package.json.
export const PROCESSOR_URL =
  "https://cdn.jsdelivr.net/npm/spessasynth_lib@4.4.13/dist/spessasynth_processor.min.js";
// The version must match the pdfjs-dist dependency in package.json.
export const PDF_WORKER_URL = "https://cdn.jsdelivr.net/npm/pdfjs-dist@6.5.438/legacy/build/pdf.worker.min.mjs";
export const SOUNDFONT_URL =
  "https://raw.githubusercontent.com/spessasus/SpessaSynth/6a6b126199013814b6eab43246e46b16295193f3/soundfonts/GeneralUserGS.sf3";
// MuseScore's MS Basic, split per instrument by this repository's demo workflow. The whole file has 51 MB.
export const MS_BASIC_URL = "https://heavy-matill.github.io/mscz-player/sounds/ms-basic/";
