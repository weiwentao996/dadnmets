import { CxForm, SwfSceneData } from './SwfTypes';

interface ActiveSoundHandle {
  soundId: number;
  source: AudioBufferSourceNode;
  gain: GainNode;
  panner: StereoPannerNode;
}

interface RasterEntry {
  canvas: HTMLCanvasElement;
  w: number;
  h: number;
  maxReached: boolean;
  pixels: Uint8ClampedArray | null;
}

const MAX_RASTER_DIM = 2048;
const MAX_TINT_CACHE = 1024;

/**
 * Manages the 1,194 vector SVGs, on-demand screen-resolution bitmap caches,
 * LRU per-pixel ColorTransform variants (for f_Skin skin-tone swaps and flashes),
 * mask Path2Ds, and WebAudio 74-sound stereo mixer.
 */
export class SwfAssets {
  public scene!: SwfSceneData;
  private shapesRaw: Record<string, string> = {};
  private shapeImages = new Map<number, HTMLImageElement>();
  private rasterCache = new Map<number, RasterEntry>();
  private maskPaths = new Map<number, Path2D | null>();
  private tintCache = new Map<string, HTMLCanvasElement>();

  // WebAudio mixer supporting volume > 100%, looping, and stereo setPan (-100..100)
  private audioCtx: AudioContext | null = null;
  private masterGain: GainNode | null = null;
  private audioBuffers = new Map<number, AudioBuffer>();
  private activeTimelineSounds = new Map<number, ActiveSoundHandle[]>();
  private muted = false;

  public loadProgress = 0;
  public ready = false;

  public async loadAll(onProgress?: (pct: number) => void): Promise<void> {
    onProgress?.(0.05);
    const [sceneRes, shapesRes] = await Promise.all([
      fetch('./assets/swfScene.json'),
      fetch('./assets/shapesBundle.json'),
    ]);
    this.scene = (await sceneRes.json()) as SwfSceneData;
    this.shapesRaw = (await shapesRes.json()) as Record<string, string>;
    onProgress?.(0.35);

    // Pre-extract mask Path2Ds for all shapes used under clipDepth layers so
    // we can release the 13.5MB raw SVG string bundle after image decoding.
    this.preExtractMaskPaths();

    // Decode all vector SVGs into HTMLImageElements in parallel batches
    const entries = Object.entries(this.shapesRaw);
    const total = entries.length;
    let done = 0;
    const batchSize = 120;

    for (let i = 0; i < total; i += batchSize) {
      const slice = entries.slice(i, i + batchSize);
      await Promise.all(
        slice.map(
          ([cidStr, svgText]) =>
            new Promise<void>((resolve) => {
              const cid = Number(cidStr);
              const blob = new Blob([svgText], { type: 'image/svg+xml;charset=utf-8' });
              const url = URL.createObjectURL(blob);
              const img = new Image();
              img.onload = () => {
                URL.revokeObjectURL(url);
                this.shapeImages.set(cid, img);
                done++;
                resolve();
              };
              img.onerror = () => {
                URL.revokeObjectURL(url);
                done++;
                resolve();
              };
              img.src = url;
            })
        )
      );
      this.loadProgress = 0.35 + (done / Math.max(1, total)) * 0.55;
      onProgress?.(this.loadProgress);
    }

    // Release raw SVG XML strings (~13.5MB) now that images & mask paths are ready
    this.shapesRaw = {};

    // Kick off audio pre-fetch & decode
    this.ensureAudioContext();
    await this.preloadSounds();
    this.loadProgress = 1;
    this.ready = true;
    onProgress?.(1);
  }

  private preExtractMaskPaths(): void {
    const maskCharIds = new Set<number>();
    const visitedSprites = new Set<number>();

    const collectSubtreeShapes = (charId: number): void => {
      const key = String(charId);
      if (this.scene.shapes[key]) {
        maskCharIds.add(charId);
        return;
      }
      if (visitedSprites.has(charId)) return;
      const sp = this.scene.sprites[key];
      if (!sp) return;
      visitedSprites.add(charId);
      for (const fr of sp.frames) {
        for (const op of fr.ops) {
          if (op[0] === 'p' && op[3] > 0) {
            collectSubtreeShapes(op[3]);
          }
        }
      }
    };

    const scanTimeline = (tl: SwfSceneData['root']): void => {
      for (const fr of tl.frames) {
        for (const op of fr.ops) {
          if (op[0] === 'p' && op[7] > 0 && op[3] > 0) {
            collectSubtreeShapes(op[3]);
          }
        }
      }
    };

    scanTimeline(this.scene.root);
    for (const sp of Object.values(this.scene.sprites)) {
      scanTimeline(sp);
    }

    for (const cid of maskCharIds) {
      this.getMaskPath(cid);
    }
  }

  public getShapeImage(charId: number): HTMLImageElement | undefined {
    return this.shapeImages.get(charId);
  }

  /**
   * Lazily rasterizes an SVG shape to an offscreen bitmap canvas sized for its
   * actual on-screen pixel dimensions, avoiding per-frame SVG re-rasterization
   * and multi-megapixel downsampling in Canvas 2D.
   */
  public getRasterizedShape(
    charId: number,
    targetW: number,
    targetH: number
  ): HTMLCanvasElement | null {
    const entry = this.getOrBuildRasterEntry(charId, targetW, targetH);
    return entry ? entry.canvas : null;
  }

  private getOrBuildRasterEntry(
    charId: number,
    targetW: number,
    targetH: number
  ): RasterEntry | null {
    const img = this.shapeImages.get(charId);
    if (!img) return null;
    const natW = img.naturalWidth;
    const natH = img.naturalHeight;
    if (natW <= 0 || natH <= 0) return null;

    const neededW = Math.max(1, Math.ceil(targetW));
    const neededH = Math.max(1, Math.ceil(targetH));

    const existing = this.rasterCache.get(charId);
    if (
      existing &&
      (existing.maxReached ||
        (existing.w >= neededW * 0.85 && existing.h >= neededH * 0.85))
    ) {
      return existing;
    }

    // Oversample slightly (1.15x) so minor scale/zoom jitters don't re-rasterize
    let reqW = Math.max(neededW, existing ? existing.w : 0);
    let reqH = Math.max(neededH, existing ? existing.h : 0);
    reqW = Math.ceil(reqW * 1.15);
    reqH = Math.ceil(reqH * 1.15);

    // Clamp to natural SVG dimensions and MAX_RASTER_DIM while preserving aspect ratio
    const maxW = Math.min(natW, MAX_RASTER_DIM);
    const maxH = Math.min(natH, MAX_RASTER_DIM);
    let scale = Math.min(1, Math.max(reqW / natW, reqH / natH));
    if (natW * scale > maxW) scale = maxW / natW;
    if (natH * scale > maxH) scale = Math.min(scale, maxH / natH);

    const w = Math.max(1, Math.min(maxW, Math.round(natW * scale)));
    const h = Math.max(1, Math.min(maxH, Math.round(natH * scale)));
    const maxReached = w >= maxW && h >= maxH;

    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const cctx = canvas.getContext('2d');
    if (!cctx) return null;
    cctx.imageSmoothingEnabled = true;
    cctx.imageSmoothingQuality = 'high';
    cctx.drawImage(img, 0, 0, w, h);

    const entry: RasterEntry = { canvas, w, h, maxReached, pixels: null };
    this.rasterCache.set(charId, entry);
    return entry;
  }

  public getMaskPath(charId: number): Path2D | null {
    if (this.maskPaths.has(charId)) {
      return this.maskPaths.get(charId) ?? null;
    }
    const raw = this.shapesRaw[String(charId)];
    if (!raw) {
      this.maskPaths.set(charId, null);
      return null;
    }
    const ds: string[] = [];
    const re = /\bd="([^"]+)"/g;
    let m: RegExpExecArray | null;
    while ((m = re.exec(raw)) !== null) {
      ds.push(m[1]);
    }
    const path = ds.length > 0 ? new Path2D(ds.join(' ')) : null;
    this.maskPaths.set(charId, path);
    return path;
  }

  /**
   * Applies exact SWF CXFORMWITHALPHA per-pixel color transform (R' = R*rm/256 + ra)
   * on the screen-sized rasterized bitmap (using cached source pixels + LRU cache)
   * for skin tones (f_Skin) and hit/explosion tints.
   */
  public getTintedShape(
    charId: number,
    targetW: number,
    targetH: number,
    cx: CxForm
  ): HTMLCanvasElement | null {
    const entry = this.getOrBuildRasterEntry(charId, targetW, targetH);
    if (!entry) return null;

    // Quantize slightly so animated fades don't explode cache size
    const qRm = cx[0] >> 2;
    const qGm = cx[1] >> 2;
    const qBm = cx[2] >> 2;
    const qRa = cx[4] >> 1;
    const qGa = cx[5] >> 1;
    const qBa = cx[6] >> 1;
    const key = `${charId}:${entry.w}:${qRm},${qGm},${qBm},${qRa},${qGa},${qBa}`;
    const cached = this.tintCache.get(key);
    if (cached) {
      // Refresh LRU order
      this.tintCache.delete(key);
      this.tintCache.set(key, cached);
      return cached;
    }

    const { w, h } = entry;
    if (!entry.pixels) {
      const readCanvas = document.createElement('canvas');
      readCanvas.width = w;
      readCanvas.height = h;
      const rctx = readCanvas.getContext('2d', { willReadFrequently: true });
      if (!rctx) return entry.canvas;
      rctx.drawImage(entry.canvas, 0, 0);
      entry.pixels = rctx.getImageData(0, 0, w, h).data;
    }

    const src = entry.pixels;
    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const cctx = canvas.getContext('2d');
    if (!cctx) return entry.canvas;

    const imgData = cctx.createImageData(w, h);
    const d = imgData.data;
    const rm = cx[0];
    const gm = cx[1];
    const bm = cx[2];
    const ra = cx[4];
    const ga = cx[5];
    const ba = cx[6];

    for (let i = 0, len = src.length; i < len; i += 4) {
      const a = src[i + 3];
      if (a === 0) continue;
      const r = ((src[i] * rm) >> 8) + ra;
      const g = ((src[i + 1] * gm) >> 8) + ga;
      const b = ((src[i + 2] * bm) >> 8) + ba;
      d[i] = r < 0 ? 0 : r > 255 ? 255 : r;
      d[i + 1] = g < 0 ? 0 : g > 255 ? 255 : g;
      d[i + 2] = b < 0 ? 0 : b > 255 ? 255 : b;
      d[i + 3] = a;
    }
    cctx.putImageData(imgData, 0, 0);

    if (this.tintCache.size >= MAX_TINT_CACHE) {
      const oldestKey = this.tintCache.keys().next().value;
      if (oldestKey !== undefined) this.tintCache.delete(oldestKey);
    }
    this.tintCache.set(key, canvas);
    return canvas;
  }

  // ---------------- WebAudio Mixer ----------------
  private ensureAudioContext(): AudioContext | null {
    if (!this.audioCtx) {
      const Ctx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      if (Ctx) {
        this.audioCtx = new Ctx();
        this.masterGain = this.audioCtx.createGain();
        this.masterGain.gain.value = this.muted ? 0 : 0.7;
        this.masterGain.connect(this.audioCtx.destination);
      }
    }
    return this.audioCtx;
  }

  public unlockAudio(): void {
    const ctx = this.ensureAudioContext();
    if (ctx && ctx.state === 'suspended') {
      ctx.resume().catch(() => {});
    }
  }

  public toggleMute(): boolean {
    this.muted = !this.muted;
    if (this.masterGain) {
      this.masterGain.gain.value = this.muted ? 0 : 0.7;
    }
    return this.muted;
  }

  public isMuted(): boolean {
    return this.muted;
  }

  private async preloadSounds(): Promise<void> {
    const ctx = this.ensureAudioContext();
    if (!ctx) return;
    const entries = Object.entries(this.scene.sounds);
    await Promise.all(
      entries.map(async ([sidStr, url]) => {
        try {
          const resp = await fetch(url);
          const arr = await resp.arrayBuffer();
          const buf = await ctx.decodeAudioData(arr);
          this.audioBuffers.set(Number(sidStr), buf);
        } catch {
          // Ignore unsupported/empty sample
        }
      })
    );
  }

  public startSoundId(
    soundId: number,
    loops = 0,
    volumePct = 100,
    panPct = 0
  ): ActiveSoundHandle | null {
    const ctx = this.ensureAudioContext();
    if (!ctx || !this.masterGain) return null;
    const buf = this.audioBuffers.get(soundId);
    if (!buf) return null;

    const source = ctx.createBufferSource();
    source.buffer = buf;
    if (loops > 1) {
      source.loop = true;
    }

    const gain = ctx.createGain();
    gain.gain.value = Math.max(0, Math.min(1.5, volumePct / 100));

    const panner = ctx.createStereoPanner();
    panner.pan.value = Math.max(-1, Math.min(1, panPct / 100));

    source.connect(gain);
    gain.connect(panner);
    panner.connect(this.masterGain);

    const handle: ActiveSoundHandle = { soundId, source, gain, panner };
    const list = this.activeTimelineSounds.get(soundId) ?? [];
    list.push(handle);
    this.activeTimelineSounds.set(soundId, list);

    source.onended = () => {
      const arr = this.activeTimelineSounds.get(soundId);
      if (arr) {
        const idx = arr.indexOf(handle);
        if (idx >= 0) arr.splice(idx, 1);
      }
    };

    try {
      source.start(0);
    } catch {
      // Ignore if context locked
    }
    return handle;
  }

  public stopSoundId(soundId: number): void {
    const list = this.activeTimelineSounds.get(soundId);
    if (!list) return;
    for (const h of list) {
      try {
        h.source.stop();
      } catch {
        // Ignore already stopped
      }
    }
    this.activeTimelineSounds.delete(soundId);
  }

  public stopAllSounds(): void {
    for (const list of this.activeTimelineSounds.values()) {
      for (const h of list) {
        try {
          h.source.stop();
        } catch {
          // Ignore
        }
      }
    }
    this.activeTimelineSounds.clear();
  }
}

/**
 * Flash ActionScript `new Sound(ownerMc)` object.
 * Note: In Flash 6, `new Sound(mc)` controls the volume/pan of sounds attached to it!
 */
export class AsSoundObject {
  private soundId: number | null = null;
  private volume = 100;
  private pan = 0;
  private handles: ActiveSoundHandle[] = [];

  constructor(private readonly assets: SwfAssets) {}

  public attachSound(exportName: string): void {
    const cid = this.assets.scene.exports[String(exportName).toLowerCase()];
    if (cid !== undefined) {
      this.soundId = cid;
    }
  }

  public start(_offsetSec = 0, loops = 0): void {
    if (this.soundId === null) return;
    // If looping music/engine, avoid stacking duplicate loops on the same Sound instance
    if (loops >= 100 && this.handles.length > 0) {
      this.stop();
    }
    const h = this.assets.startSoundId(this.soundId, loops, this.volume, this.pan);
    if (h) {
      this.handles.push(h);
      h.source.addEventListener('ended', () => {
        const idx = this.handles.indexOf(h);
        if (idx >= 0) this.handles.splice(idx, 1);
      });
    }
  }

  public stop(): void {
    for (const h of this.handles) {
      try {
        h.source.stop();
      } catch {
        // Ignore
      }
    }
    this.handles = [];
    if (this.soundId !== null) {
      this.assets.stopSoundId(this.soundId);
    }
  }

  public setVolume(vol: number): void {
    this.volume = Number.isFinite(vol) ? vol : 100;
    const gainVal = Math.max(0, Math.min(1.5, this.volume / 100));
    for (const h of this.handles) {
      h.gain.gain.value = gainVal;
    }
  }

  public setPan(pan: number): void {
    this.pan = Number.isFinite(pan) ? pan : 0;
    const panVal = Math.max(-1, Math.min(1, this.pan / 100));
    for (const h of this.handles) {
      h.panner.pan.value = panVal;
    }
  }
}
