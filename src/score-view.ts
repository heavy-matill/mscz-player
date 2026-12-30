import type { OpenSheetMusicDisplay } from "opensheetmusicdisplay";

interface Box {
  measure: number;
  x: number;
  y: number;
  width: number;
  height: number;
}

// OSMD lays out in staff spaces; one unit is 10 px at zoom 1.
const UNIT = 10;
const STAFF_HEIGHT = 4;
const PADDING = 1.5;

export class ScoreView {
  private osmd: OpenSheetMusicDisplay | null = null;
  private musicXml: string | null = null;
  private drawn: { musicXml: string; part: number | null } | null = null;
  private part: number | null = 0;
  private active = false;
  private queue: Promise<void> = Promise.resolve();
  private boxes: Box[] = [];
  private highlight = document.createElement("div");
  private playhead = document.createElement("div");
  private current = -1;
  private width = 0;
  private resizeTimer = 0;
  private resizeObserver: ResizeObserver;

  constructor(private container: HTMLElement, private sheet: HTMLElement, onMeasureClick: (measure: number) => void) {
    this.highlight.className = "measure-highlight";
    this.playhead.className = "playhead";
    container.append(this.highlight, this.playhead);
    container.addEventListener("click", (event) => {
      const bounds = sheet.getBoundingClientRect();
      const x = event.clientX - bounds.left;
      const y = event.clientY - bounds.top;
      const box = this.boxes.find((b) => x >= b.x && x <= b.x + b.width && y >= b.y && y <= b.y + b.height);
      if (box) onMeasureClick(box.measure);
    });
    this.resizeObserver = new ResizeObserver(() => {
      window.clearTimeout(this.resizeTimer);
      this.resizeTimer = window.setTimeout(() => {
        if (this.active && this.boxes.length && sheet.clientWidth !== this.width) this.render();
      }, 200);
    });
    this.resizeObserver.observe(sheet);
  }

  destroy(): void {
    this.resizeObserver.disconnect();
    window.clearTimeout(this.resizeTimer);
    this.load(null);
  }

  /** Sets the score, which is only drawn by `show`. */
  load(musicXml: string | null): void {
    this.musicXml = musicXml;
    this.drawn = null;
    this.boxes = [];
    this.sheet.replaceChildren();
    this.osmd = null;
    this.hideCursor();
  }

  /** Draws one part, or every part for `null`. The renderer is downloaded on first use. */
  show(part: number | null): Promise<void> {
    this.active = true;
    this.part = part;
    const next = this.queue.then(() => this.draw());
    this.queue = next.catch(() => {});
    return next;
  }

  /** Stops redrawing while the notation is not visible. */
  hide(): void {
    this.active = false;
  }

  private async draw(): Promise<void> {
    const musicXml = this.musicXml;
    if (!this.active || musicXml === null) return;
    const { OpenSheetMusicDisplay } = await import("opensheetmusicdisplay");
    if (musicXml !== this.musicXml) return;
    if (this.drawn?.musicXml !== musicXml) {
      this.sheet.replaceChildren();
      const osmd = new OpenSheetMusicDisplay(this.sheet, {
        autoResize: false,
        backend: "svg",
        drawingParameters: "compacttight",
        autoGenerateMultipleRestMeasuresFromRestMeasures: false,
      });
      // Collapsed rests would break the one-to-one mapping to the playback timeline.
      osmd.EngravingRules.RenderMultipleRestMeasures = false;
      await osmd.load(musicXml);
      if (musicXml !== this.musicXml) return;
      this.osmd = osmd;
    } else if (this.drawn.part === this.part && this.sheet.clientWidth === this.width) {
      return;
    }
    const part = this.part;
    this.osmd!.Sheet.Instruments.forEach(
      (instrument, index) => (instrument.Visible = part === null || index === part),
    );
    this.render();
    this.drawn = { musicXml, part };
  }

  private render(): void {
    const osmd = this.osmd!;
    osmd.render();
    this.width = this.sheet.clientWidth;
    const scale = UNIT * osmd.zoom;
    this.boxes = [];
    osmd.GraphicSheet.MeasureList.forEach((staves, measure) => {
      const visible = staves.filter((staff) => staff?.ParentStaff.ParentInstrument.Visible);
      if (!visible.length) return;
      const tops = visible.map((staff) => staff.PositionAndShape.AbsolutePosition.y);
      const top = Math.min(...tops) - PADDING;
      const bottom = Math.max(...tops) + STAFF_HEIGHT + PADDING;
      const { AbsolutePosition, Size } = visible[0].PositionAndShape;
      this.boxes.push({
        measure,
        x: AbsolutePosition.x * scale,
        y: top * scale,
        width: Size.width * scale,
        height: (bottom - top) * scale,
      });
    });
    this.current = -1;
  }

  moveCursor(measure: number, fraction: number, follow: boolean): void {
    const box = this.boxes.find((candidate) => candidate.measure === measure);
    if (!box) return this.hideCursor();
    const left = this.sheet.offsetLeft + box.x;
    const top = `${this.sheet.offsetTop + box.y}px`;
    const height = `${box.height}px`;
    Object.assign(this.highlight.style, { display: "block", left: `${left}px`, top, width: `${box.width}px`, height });
    Object.assign(this.playhead.style, { display: "block", left: `${left + box.width * fraction}px`, top, height });
    if (follow && measure !== this.current) {
      const view = this.container.getBoundingClientRect();
      const rect = this.highlight.getBoundingClientRect();
      if (rect.top < view.top || rect.bottom > view.bottom) {
        this.container.scrollBy({ top: rect.top - view.top - 40, behavior: "smooth" });
      }
    }
    this.current = measure;
  }

  private hideCursor(): void {
    this.current = -1;
    this.highlight.style.display = this.playhead.style.display = "none";
  }
}
