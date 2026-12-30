import { OpenSheetMusicDisplay } from "opensheetmusicdisplay";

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
  private osmd: OpenSheetMusicDisplay;
  private boxes: Box[] = [];
  private highlight = document.createElement("div");
  private playhead = document.createElement("div");
  private current = -1;
  private width = 0;
  private resizeTimer = 0;
  private resizeObserver: ResizeObserver;

  constructor(private container: HTMLElement, private sheet: HTMLElement, onMeasureClick: (measure: number) => void) {
    this.osmd = new OpenSheetMusicDisplay(sheet, {
      autoResize: false,
      backend: "svg",
      drawingParameters: "compacttight",
      autoGenerateMultipleRestMeasuresFromRestMeasures: false,
    });
    // Collapsed rests would break the one-to-one mapping to the playback timeline.
    this.osmd.EngravingRules.RenderMultipleRestMeasures = false;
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
        if (this.boxes.length && sheet.clientWidth !== this.width) this.render();
      }, 200);
    });
    this.resizeObserver.observe(sheet);
  }

  destroy(): void {
    this.resizeObserver.disconnect();
    window.clearTimeout(this.resizeTimer);
  }

  async load(musicXml: string): Promise<void> {
    this.boxes = [];
    this.hideCursor();
    await this.osmd.load(musicXml);
  }

  get partCount(): number {
    return this.osmd.Sheet.Instruments.length;
  }

  /** Shows one part, or every part for `null`. */
  showPart(part: number | null): void {
    this.osmd.Sheet.Instruments.forEach((instrument, index) => (instrument.Visible = part === null || index === part));
    this.render();
  }

  private render(): void {
    this.osmd.render();
    this.width = this.sheet.clientWidth;
    const scale = UNIT * this.osmd.zoom;
    this.boxes = [];
    this.osmd.GraphicSheet.MeasureList.forEach((staves, measure) => {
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
