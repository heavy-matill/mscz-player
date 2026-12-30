import type { PdfSheet } from "./pdf-view.ts";

/** A score exported with MuseScore, which plays without converting the `.mscz` in the browser. */
export interface ScoreExport {
  title?: string;
  /** URL or file contents of the MIDI export. */
  midi: string | Blob;
  /** PDFs with bar positions. The full score (the entry without `part`) is required. */
  sheets: PdfSheet[];
  /** The `.mscz`, to also offer the notation view. Only then webmscore is downloaded. */
  score?: string | Blob;
}

/** Index of the part called `name`: an exact match, else the only part containing it. */
export function findPart(name: string, partNames: string[]): number {
  const wanted = name.toLowerCase();
  const names = partNames.map((part) => part.toLowerCase());
  const exact = names.indexOf(wanted);
  if (exact >= 0) return exact;
  const containing = names.flatMap((part, index) => (part.includes(wanted) ? [index] : []));
  return containing.length === 1 ? containing[0] : -1;
}

const extension = (file: File) => file.name.slice(file.name.lastIndexOf(".") + 1).toLowerCase();
const baseName = (file: File) => file.name.slice(0, file.name.lastIndexOf("."));

/**
 * Sorts chosen files into what `open` takes. Sheets are matched by name: `Song.pdf` and `Song.mpos`
 * are the full score, `Song - Alto Saxophone.pdf` (or `Song-Alto Saxophone.pdf`) is a part.
 */
export function fromFiles(files: File[]): { source: File | ScoreExport; sheets: PdfSheet[] } {
  const midi = files.find((file) => ["mid", "midi"].includes(extension(file)));
  const score = files.find((file) => extension(file) === "mscz");
  const main = midi ?? score;
  if (!main) throw new Error("Please choose a .mscz or .mid file");

  const title = baseName(main);
  const pdfs = files.filter((file) => extension(file) === "pdf");
  const positions = files.filter((file) => extension(file) === "mpos");
  const sheets = pdfs.map((pdf): PdfSheet => {
    const name = baseName(pdf);
    const mpos = positions.find((file) => baseName(file) === name);
    if (!mpos) throw new Error(`${name}.mpos is missing`);
    if (name === title) return { pdf, positions: mpos };
    if (!name.startsWith(title)) throw new Error(`${pdf.name} is not named like ${main.name}`);
    return { part: name.slice(title.length).replace(/^[\s_-]+/, ""), pdf, positions: mpos };
  });

  if (!midi) return { source: main, sheets };
  return { source: { title, midi, score, sheets }, sheets };
}
