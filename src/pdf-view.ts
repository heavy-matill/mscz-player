import type { PDFDocumentProxy } from "pdfjs-dist";
import { alignToTempos, measureAt, type MeasureEvent } from "./timeline.ts";

/** A PDF exported by MuseScore with the bar positions (`.mpos`) of the same score. */
export interface PdfSheet {
  /** Part name as listed under "Show" (or a unique piece of it), omitted for the full score. */
  part?: string;
  /** URL or file contents. */
  pdf: string | Blob;
  /** Exported with `MuseScore4 -r 1200 -o score.mpos score.mscz`. */
  positions: string | Blob;
}

interface Box {
  id: number;
  page: number;
  x: number;
  y: number;
  width: number;
  height: number;
}

// .mpos coordinates per PDF point at an export resolution of 1200 dpi.
const UNITS_PER_POINT = 200;
const A4_WIDTH = 595;
const MAX_SCALE = 1.6;
// Browsers refuse larger canvases, which a score exported in continuous view would need.
const MAX_CANVAS_PIXELS = 16_000_000;
const MAX_CANVAS_SIDE = 16_000;
const PADDING = 12;
const SCROLLBAR = 16;

export async function download(source: string | Blob): Promise<ArrayBuffer> {
  if (typeof source !== "string") return source.arrayBuffer();
  const response = await fetch(source);
  if (!response.ok) throw new Error(`Download of ${source} failed (${response.status})`);
  return response.arrayBuffer();
}

export function readPositions(xml: string) {
  const mpos = new DOMParser().parseFromString(xml, "application/xml");
  const number = (node: Element, name: string) => Number(node.getAttribute(name));
  const boxes: Box[] = [...mpos.querySelectorAll("element")].map((node) => ({
    id: number(node, "id"),
    page: number(node, "page"),
    x: number(node, "x") / UNITS_PER_POINT,
    y: number(node, "y") / UNITS_PER_POINT,
    width: number(node, "sx") / UNITS_PER_POINT,
    height: number(node, "sy") / UNITS_PER_POINT,
  }));
  const events: MeasureEvent[] = [...mpos.querySelectorAll("event")].map((node) => ({
    elid: number(node, "elid"),
    position: number(node, "position"),
  }));
  if (!boxes.length || !events.length) throw new Error("The file contains no bar positions");
  return { boxes, events };
}

export class PdfView {
  private pages = document.createElement("div");
  private highlight = document.createElement("div");
  private playhead = document.createElement("div");
  private document_: PDFDocumentProxy | null = null;
  private boxes: Box[] = [];
  private events: MeasureEvent[] = [];
  private current = -1;
  private scale = 1;
  private width = 0;
  private height = 0;
  private generation = 0;
  private rendering = 0;
  private resizeTimer = 0;
  private resizeObserver: ResizeObserver;

  constructor(
    private container: HTMLElement,
    private workerUrl: string,
    onBarClick: (events: MeasureEvent[], bar: number) => void,
  ) {
    this.pages.className = "mscz-player__pages";
    this.highlight.className = "measure-highlight";
    this.playhead.className = "playhead";
    container.append(this.pages, this.highlight, this.playhead);
    this.pages.addEventListener("click", (event) => {
      const page = (event.target as Element).closest("canvas");
      if (!page) return;
      const bounds = page.getBoundingClientRect();
      const x = (event.clientX - bounds.left) / this.scale;
      const y = (event.clientY - bounds.top) / this.scale;
      const index = [...this.pages.children].indexOf(page);
      const box = this.boxes.find(
        (b) => b.page === index && x >= b.x && x <= b.x + b.width && y >= b.y && y <= b.y + b.height,
      );
      if (box) onBarClick(this.events, box.id);
    });
    this.resizeObserver = new ResizeObserver(() => {
      window.clearTimeout(this.resizeTimer);
      this.resizeTimer = window.setTimeout(() => {
        const resized = container.clientWidth !== this.width || container.clientHeight !== this.height;
        if (this.document_ && resized) void this.render().catch(console.error);
      }, 200);
    });
    this.resizeObserver.observe(container);
  }

  destroy(): void {
    this.resizeObserver.disconnect();
    window.clearTimeout(this.resizeTimer);
    this.clear();
  }

  clear(): void {
    this.generation++;
    this.rendering++;
    void this.document_?.loadingTask.destroy();
    this.document_ = null;
    this.boxes = [];
    this.events = [];
    this.pages.replaceChildren();
    this.hideCursor();
  }

  /** Loads and draws a sheet. A later call or `clear()` supersedes it. */
  async show(sheet: PdfSheet, tempos: Record<number, number>): Promise<void> {
    this.clear();
    const generation = this.generation;
    const [pdfjs, data, positions] = await Promise.all([
      // The legacy build also runs in browsers that are not brand new.
      import("pdfjs-dist/legacy/build/pdf.mjs"),
      download(sheet.pdf),
      download(sheet.positions),
    ]);
    if (generation !== this.generation) return;
    pdfjs.GlobalWorkerOptions.workerSrc = this.workerUrl;
    const { boxes, events } = readPositions(new TextDecoder().decode(positions));
    const loaded = await pdfjs.getDocument({ data: new Uint8Array(data) }).promise;
    if (generation !== this.generation) return void loaded.loadingTask.destroy();
    this.document_ = loaded;
    this.boxes = boxes;
    this.events = alignToTempos(events, tempos);
    this.container.scrollTo(0, 0);
    await this.render();
  }

  private async render(): Promise<void> {
    const rendering = ++this.rendering;
    try {
      await this.draw(rendering);
    } catch (error) {
      // pdf.js throws when another sheet replaces the one being drawn.
      if (rendering === this.rendering) throw error;
    }
  }

  private async draw(rendering: number): Promise<void> {
    const pdf = this.document_;
    if (!pdf) return;
    this.width = this.container.clientWidth;
    this.height = this.container.clientHeight;
    const canvases: HTMLCanvasElement[] = [];
    let scale = 1;
    for (let number = 1; number <= pdf.numPages; number++) {
      const page = await pdf.getPage(number);
      if (rendering !== this.rendering) return;
      const size = page.getViewport({ scale: 1 });
      // Fits an A4 page to the width; wider pages keep that size and scroll sideways.
      scale = Math.min(MAX_SCALE, (this.width - 2 * PADDING) / Math.min(size.width, A4_WIDTH));
      // A strip from continuous view should also fit the height, to show all its staves.
      if (size.width > size.height) {
        scale = Math.min(scale, (this.height - 2 * PADDING - SCROLLBAR) / size.height);
      }
      const viewport = page.getViewport({ scale });
      const density = Math.min(
        window.devicePixelRatio,
        Math.sqrt(MAX_CANVAS_PIXELS / (viewport.width * viewport.height)),
        MAX_CANVAS_SIDE / viewport.width,
      );
      const canvas = document.createElement("canvas");
      canvas.width = Math.floor(viewport.width * density);
      canvas.height = Math.floor(viewport.height * density);
      canvas.style.width = `${viewport.width}px`;
      canvas.style.height = `${viewport.height}px`;
      await page.render({ canvas, viewport, transform: [density, 0, 0, density, 0, 0] }).promise;
      if (rendering !== this.rendering) return;
      canvases.push(canvas);
    }
    this.scale = scale;
    this.pages.replaceChildren(...canvases);
    this.current = -1;
  }

  moveCursor(seconds: number, duration: number, follow: boolean): void {
    const played = measureAt(this.events, seconds, duration);
    const box = played && this.boxes.find((candidate) => candidate.id === played.measure);
    const page = box && (this.pages.children[box.page] as HTMLElement | undefined);
    if (!played || !box || !page) return this.hideCursor();
    const left = page.offsetLeft + box.x * this.scale;
    const width = box.width * this.scale;
    const top = `${page.offsetTop + box.y * this.scale}px`;
    const height = `${box.height * this.scale}px`;
    Object.assign(this.highlight.style, { display: "block", left: `${left}px`, top, width: `${width}px`, height });
    Object.assign(this.playhead.style, { display: "block", left: `${left + width * played.fraction}px`, top, height });
    if (follow && played.measure !== this.current) {
      const view = this.container.getBoundingClientRect();
      const rect = this.highlight.getBoundingClientRect();
      const x = rect.left < view.left || rect.right > view.right ? rect.left - view.left - 40 : 0;
      const y = rect.top < view.top || rect.bottom > view.bottom ? rect.top - view.top - 40 : 0;
      if (x || y) this.container.scrollBy({ left: x, top: y, behavior: "smooth" });
    }
    this.current = played.measure;
  }

  private hideCursor(): void {
    this.current = -1;
    this.highlight.style.display = this.playhead.style.display = "none";
  }
}
