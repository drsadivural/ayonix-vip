/**
 * Live view frames, shown as soon as they can be and never late.
 *
 * Frames come over the relay socket as JPEGs, up to 25 a second. Decoding
 * one takes the browser a few milliseconds, sometimes more (a big frame, a
 * busy tab, a slow laptop). Starting a decode for every frame as it arrives,
 * as the player once did, lets several run at once: they finish out of
 * order (the picture steps back), and when they cannot keep up they queue
 * (the picture falls further and further behind).
 *
 * Here one frame is decoded at a time. While it decodes, a newer arrival
 * replaces any frame still waiting, so the next decode is always of the
 * newest. A decoded frame is drawn on the screen's next refresh. Nothing is
 * decoded while the tab is hidden; on its return, the newest frame is.
 */
import type { FrameFaces } from "@/lib/relayClient";

export interface LiveFrame {
  seq: number;
  /** The sender's clock, ms (32-bit, see frameLatency). */
  tsMs: number;
  jpeg: Uint8Array;
  /** The faces sent with this frame, if any. */
  faces: FrameFaces | null;
}

/** What a decode gives: an ImageBitmap in a browser. */
export interface Decoded {
  readonly width: number;
  readonly height: number;
  close?: () => void;
}

export interface RendererDeps<B extends Decoded = ImageBitmap> {
  decode?: (blob: Blob) => Promise<B>;
  /** Run on the next screen refresh (requestAnimationFrame). */
  schedule?: (cb: () => void) => void;
  /** Whether the page is out of sight (document.hidden). */
  hidden?: () => boolean;
}

export class LatestFrameRenderer<B extends Decoded = ImageBitmap> {
  /** Frames drawn. */
  drawn = 0;
  /** Frames a newer one overtook before they were drawn. */
  skipped = 0;

  private pending: LiveFrame | null = null;
  private ready: { image: B; frame: LiveFrame } | null = null;
  private decoding = false;
  private scheduled = false;
  private closed = false;
  private readonly decode: (blob: Blob) => Promise<B>;
  private readonly schedule: (cb: () => void) => void;
  private readonly hidden: () => boolean;

  constructor(
    private readonly draw: (image: B, frame: LiveFrame) => void,
    deps: RendererDeps<B> = {},
  ) {
    this.decode = deps.decode ?? ((blob) => createImageBitmap(blob) as unknown as Promise<B>);
    this.schedule = deps.schedule ?? ((cb) => requestAnimationFrame(() => cb()));
    this.hidden = deps.hidden ?? (() => typeof document !== "undefined" && document.hidden);
  }

  /** A frame arrived: it replaces any still waiting. */
  push(frame: LiveFrame): void {
    if (this.closed) return;
    if (this.pending) this.skipped++;
    this.pending = frame;
    void this.pump();
  }

  /** The page is in sight again: show the newest frame. */
  resume(): void {
    void this.pump();
  }

  close(): void {
    this.closed = true;
    this.pending = null;
    this.ready?.image.close?.();
    this.ready = null;
  }

  private async pump(): Promise<void> {
    if (this.decoding || this.closed || !this.pending || this.hidden()) return;
    const frame = this.pending;
    this.pending = null;
    this.decoding = true;
    try {
      // A copy backed by a plain ArrayBuffer (Blob wants one, not a view on a shared one).
      const bytes = new Uint8Array(frame.jpeg.byteLength);
      bytes.set(frame.jpeg);
      const image = await this.decode(new Blob([bytes], { type: "image/jpeg" }));
      if (this.closed) {
        image.close?.();
      } else {
        if (this.ready) {
          // Decoded, but the screen has not refreshed since the last one.
          this.ready.image.close?.();
          this.skipped++;
        }
        this.ready = { image, frame };
        this.requestDraw();
      }
    } catch {
      // A frame that does not decode is skipped; the next one may.
    } finally {
      this.decoding = false;
      if (this.pending) void this.pump();
    }
  }

  private requestDraw(): void {
    if (this.scheduled) return;
    this.scheduled = true;
    this.schedule(() => {
      this.scheduled = false;
      const r = this.ready;
      this.ready = null;
      if (!r) return;
      if (this.closed) {
        r.image.close?.();
        return;
      }
      try {
        this.draw(r.image, r.frame);
        this.drawn++;
      } finally {
        r.image.close?.();
      }
    });
  }
}
