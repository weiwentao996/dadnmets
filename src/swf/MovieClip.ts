import { SwfAssets } from './SwfAssets';
import type { SwfRuntime } from './SwfRuntime';
import {
  Bounds,
  ButtonData,
  CxForm,
  EditTextData,
  IDENTITY_MATRIX,
  invertMatrix,
  isIdentityRgbCxForm,
  Matrix2D,
  multiplyMatrix,
  TimelineData,
} from './SwfTypes';

const TIMELINE_DEPTH_OFFSET = -16384;
const CULL_MARGIN = 16;
const renderMatrixStack: Matrix2D[] = [];
const cxFormStack: CxForm[] = [];

export interface RenderState {
  scale: number;
  alpha: number;
}

function concatCxFormInto(depth: number, parent: CxForm, child: CxForm | null): CxForm {
  if (!child) return parent;
  let out = cxFormStack[depth];
  if (!out) {
    out = [256, 256, 256, 256, 0, 0, 0, 0];
    cxFormStack[depth] = out;
  }
  out[0] = (parent[0] * child[0]) >> 8;
  out[1] = (parent[1] * child[1]) >> 8;
  out[2] = (parent[2] * child[2]) >> 8;
  out[3] = (parent[3] * child[3]) >> 8;
  let v = ((parent[0] * child[4]) >> 8) + parent[4];
  out[4] = v < -255 ? -255 : v > 255 ? 255 : v;
  v = ((parent[1] * child[5]) >> 8) + parent[5];
  out[5] = v < -255 ? -255 : v > 255 ? 255 : v;
  v = ((parent[2] * child[6]) >> 8) + parent[6];
  out[6] = v < -255 ? -255 : v > 255 ? 255 : v;
  v = ((parent[3] * child[7]) >> 8) + parent[7];
  out[7] = v < -255 ? -255 : v > 255 ? 255 : v;
  return out;
}

function scaleAlphaCxFormInto(depth: number, base: CxForm, alphaPct: number): CxForm {
  let out = cxFormStack[depth];
  if (!out) {
    out = [256, 256, 256, 256, 0, 0, 0, 0];
    cxFormStack[depth] = out;
  }
  out[0] = base[0];
  out[1] = base[1];
  out[2] = base[2];
  out[3] = Math.round((base[3] * (alphaPct > 0 ? alphaPct : 0)) / 100);
  out[4] = base[4];
  out[5] = base[5];
  out[6] = base[6];
  out[7] = base[7];
  return out;
}

function composeRenderMatrix(
  depth: number,
  parent: Matrix2D,
  local: Matrix2D
): Matrix2D {
  let out = renderMatrixStack[depth];
  if (!out) {
    out = [1, 0, 0, 1, 0, 0];
    renderMatrixStack[depth] = out;
  }
  out[0] = parent[0] * local[0] + parent[2] * local[1];
  out[1] = parent[1] * local[0] + parent[3] * local[1];
  out[2] = parent[0] * local[2] + parent[2] * local[3];
  out[3] = parent[1] * local[2] + parent[3] * local[3];
  out[4] = parent[0] * local[4] + parent[2] * local[5] + parent[4];
  out[5] = parent[1] * local[4] + parent[3] * local[5] + parent[5];
  return out;
}

function intersectsStage(
  m: Matrix2D,
  xmin: number,
  ymin: number,
  xmax: number,
  ymax: number,
  stageWidth: number,
  stageHeight: number
): boolean {
  const x1 = m[0] * xmin + m[2] * ymin + m[4];
  const y1 = m[1] * xmin + m[3] * ymin + m[5];
  const x2 = m[0] * xmax + m[2] * ymin + m[4];
  const y2 = m[1] * xmax + m[3] * ymin + m[5];
  const x3 = m[0] * xmin + m[2] * ymax + m[4];
  const y3 = m[1] * xmin + m[3] * ymax + m[5];
  const x4 = m[0] * xmax + m[2] * ymax + m[4];
  const y4 = m[1] * xmax + m[3] * ymax + m[5];

  const left = Math.min(x1, x2, x3, x4);
  const right = Math.max(x1, x2, x3, x4);
  const top = Math.min(y1, y2, y3, y4);
  const bottom = Math.max(y1, y2, y3, y4);
  return (
    right >= -CULL_MARGIN &&
    left <= stageWidth + CULL_MARGIN &&
    bottom >= -CULL_MARGIN &&
    top <= stageHeight + CULL_MARGIN
  );
}

export type DisplayChild = MovieClip | ShapeLeaf | ButtonLeaf | EditTextLeaf;

export interface LeafBase {
  kind: 'mc' | 'shape' | 'button' | 'edittext';
  charId: number;
  depth: number;
  clipDepth: number;
  name: string;
  _parent: MovieClip | null;
  matrix: Matrix2D;
  cxform: CxForm | null;
  timelinePlaced: boolean;
  getLocalBounds(): Bounds | null;
}

export class ShapeLeaf implements LeafBase {
  public readonly kind = 'shape' as const;
  public clipDepth = 0;
  public name = '';
  public timelinePlaced = true;

  constructor(
    public readonly charId: number,
    public depth: number,
    public _parent: MovieClip | null,
    public matrix: Matrix2D,
    public cxform: CxForm | null,
    private readonly meta: [number, number, number, number]
  ) {}

  public getLocalBounds(): Bounds {
    const [w, h, dx, dy] = this.meta;
    return { xmin: dx, ymin: dy, xmax: dx + w, ymax: dy + h };
  }
}

export class EditTextLeaf implements LeafBase {
  public readonly kind = 'edittext' as const;
  public clipDepth = 0;
  public name = '';
  public timelinePlaced = true;

  constructor(
    public readonly charId: number,
    public depth: number,
    public _parent: MovieClip | null,
    public matrix: Matrix2D,
    public cxform: CxForm | null,
    public readonly data: EditTextData
  ) {}

  public getLocalBounds(): Bounds {
    const [xmin, ymin, xmax, ymax] = this.data.bounds;
    return { xmin, ymin, xmax, ymax };
  }
}

export class ButtonLeaf implements LeafBase {
  public readonly kind = 'button' as const;
  public clipDepth = 0;
  public name = '';
  public timelinePlaced = true;
  public hovered = false;
  public pressed = false;
  private hitChildren: DisplayChild[] = [];
  private upChildren: DisplayChild[] = [];
  private overChildren: DisplayChild[] = [];
  private downChildren: DisplayChild[] = [];

  constructor(
    public readonly charId: number,
    public depth: number,
    public _parent: MovieClip,
    public matrix: Matrix2D,
    public cxform: CxForm | null,
    public readonly data: ButtonData,
    rt: SwfRuntime
  ) {
    this.upChildren = this.instantiateState(data.states.up, rt);
    this.overChildren = this.instantiateState(data.states.over, rt);
    this.downChildren = this.instantiateState(data.states.down, rt);
    this.hitChildren = this.instantiateState(data.states.hit, rt);
  }

  private instantiateState(
    records: ButtonData['states']['up'],
    rt: SwfRuntime
  ): DisplayChild[] {
    const list: DisplayChild[] = [];
    for (const [d, cid, mat, cx] of records) {
      const ch = rt.instantiateCharacter(cid, d + TIMELINE_DEPTH_OFFSET, this._parent, '', mat, cx, 0, null, true);
      if (ch) list.push(ch);
    }
    return list;
  }

  public getActiveChildren(): DisplayChild[] {
    if (this.pressed && this.downChildren.length > 0) return this.downChildren;
    if (this.hovered && this.overChildren.length > 0) return this.overChildren;
    return this.upChildren;
  }

  public getHitChildren(): DisplayChild[] {
    return this.hitChildren.length > 0 ? this.hitChildren : this.upChildren;
  }

  public stepButtonAnims(): void {
    for (const ch of this.getActiveChildren()) {
      if (ch.kind === 'mc') ch.advancePlayheadRecursive();
    }
  }

  public getLocalBounds(): Bounds | null {
    return computeGroupBounds(this.getActiveChildren());
  }
}

interface DesiredOpSpec {
  charId: number;
  name: string;
  matrix: Matrix2D;
  cxform: CxForm | null;
  clipDepth: number;
  clipActions: Record<string, number[]> | null;
}

/**
 * Authentic Flash Player 6 MovieClip supporting exact timeline stepping,
 * case-insensitive properties, AS1 ColorTransforms, swapDepths (-16384 offset),
 * attachMovie, localToGlobal, dynamic _width/_height, and clipDepth vector masks.
 */
export class MovieClip implements LeafBase {
  public readonly kind = 'mc' as const;
  public clipDepth = 0;
  public timelinePlaced = true;

  public currentFrame = 0;
  public playing = true;
  public removed = false;

  // Transform state
  private rawMatrix: Matrix2D = [...IDENTITY_MATRIX];
  private cachedMatrix: Matrix2D = [1, 0, 0, 1, 0, 0];
  private matrixDirty = false;
  private scriptModified = false;
  private _xVal = 0;
  private _yVal = 0;
  private _xscaleVal = 100;
  private _yscaleVal = 100;
  private _rotationVal = 0;
  private _alphaVal = 100;
  public _visible = true;

  private cachedLocalBounds: Bounds | null = null;
  private boundsDirty = true;

  public cxform: CxForm | null = null;
  public scriptCxform: CxForm | null = null;
  public clipActions: Record<string, number[]> | null = null;
  public onBeforeRender:
    | ((ctx: CanvasRenderingContext2D, world: Matrix2D, scale: number, alpha: number) => void)
    | null = null;
  public onAfterRender:
    | ((ctx: CanvasRenderingContext2D, world: Matrix2D, scale: number, alpha: number) => void)
    | null = null;

  /** Arbitrary case-insensitive ActionScript properties & functions on this MovieClip */
  public readonly props = new Map<string, any>();

  /** Children indexed by signed AS depth */
  public readonly childrenByDepth = new Map<number, DisplayChild>();

  /** O(1) lowercase instance name index for MovieClip children */
  private readonly childrenByName = new Map<string, MovieClip>();

  private sortedChildren: DisplayChild[] | null = null;

  constructor(
    public readonly charId: number,
    public depth: number,
    public _parent: MovieClip | null,
    public name: string,
    initialMatrix: Matrix2D,
    initialCxform: CxForm | null,
    public readonly timeline: TimelineData,
    public readonly rt: SwfRuntime
  ) {
    this.setTimelineMatrix(initialMatrix);
    this.cxform = initialCxform;
  }

  public get matrix(): Matrix2D {
    if (!this.scriptModified) {
      return this.rawMatrix;
    }
    if (this.matrixDirty) {
      const sx = this._xscaleVal * 0.01;
      const sy = this._yscaleVal * 0.01;
      const out = this.cachedMatrix;
      if (this._rotationVal === 0) {
        out[0] = sx;
        out[1] = 0;
        out[2] = 0;
        out[3] = sy;
      } else {
        const rad = (this._rotationVal * Math.PI) / 180;
        const cos = Math.cos(rad);
        const sin = Math.sin(rad);
        out[0] = sx * cos;
        out[1] = sx * sin;
        out[2] = -sy * sin;
        out[3] = sy * cos;
      }
      out[4] = this._xVal;
      out[5] = this._yVal;
      this.matrixDirty = false;
    }
    return this.cachedMatrix;
  }

  public set matrix(m: Matrix2D) {
    this.setTimelineMatrix(m);
  }

  public setTimelineMatrix(m: Matrix2D): void {
    if (this.scriptModified) return;
    this.rawMatrix = m;
    this._xVal = m[4];
    this._yVal = m[5];
    const det = m[0] * m[3] - m[1] * m[2];
    const sx = Math.hypot(m[0], m[1]);
    const sy = Math.hypot(m[2], m[3]);
    if (det < 0) {
      // Horizontal flip convention matching Flash IDE & f_FlipChar (_xscale *= -1)
      this._xscaleVal = -sx * 100;
      this._yscaleVal = sy * 100;
      this._rotationVal = (Math.atan2(-m[1], -m[0]) * 180) / Math.PI;
    } else {
      this._xscaleVal = sx * 100;
      this._yscaleVal = sy * 100;
      this._rotationVal = (Math.atan2(m[1], m[0]) * 180) / Math.PI;
    }
    this._parent?.markBoundsDirty();
  }

  public markBoundsDirty(): void {
    let cur: MovieClip | null = this;
    while (cur && !cur.boundsDirty) {
      cur.boundsDirty = true;
      cur = cur._parent;
    }
  }

  // ---- Built-in Flash _properties ----
  public get _x(): number {
    return this._xVal;
  }
  public set _x(v: number) {
    if (this._xVal !== v || !this.scriptModified) {
      this._xVal = v;
      this.scriptModified = true;
      this.matrixDirty = true;
      this._parent?.markBoundsDirty();
    }
  }

  public get _y(): number {
    return this._yVal;
  }
  public set _y(v: number) {
    if (this._yVal !== v || !this.scriptModified) {
      this._yVal = v;
      this.scriptModified = true;
      this.matrixDirty = true;
      this._parent?.markBoundsDirty();
    }
  }

  public get _xscale(): number {
    return this._xscaleVal;
  }
  public set _xscale(v: number) {
    if (this._xscaleVal !== v || !this.scriptModified) {
      this._xscaleVal = v;
      this.scriptModified = true;
      this.matrixDirty = true;
      this._parent?.markBoundsDirty();
    }
  }

  public get _yscale(): number {
    return this._yscaleVal;
  }
  public set _yscale(v: number) {
    if (this._yscaleVal !== v || !this.scriptModified) {
      this._yscaleVal = v;
      this.scriptModified = true;
      this.matrixDirty = true;
      this._parent?.markBoundsDirty();
    }
  }

  public get _rotation(): number {
    return this._rotationVal;
  }
  public set _rotation(v: number) {
    // Wrap to -180..180 like Flash
    let r = v % 360;
    if (r > 180) r -= 360;
    else if (r < -180) r += 360;
    if (this._rotationVal !== r || !this.scriptModified) {
      this._rotationVal = r;
      this.scriptModified = true;
      this.matrixDirty = true;
      this._parent?.markBoundsDirty();
    }
  }

  public get _alpha(): number {
    return this._alphaVal;
  }
  public set _alpha(v: number) {
    this._alphaVal = v;
  }

  public get _width(): number {
    const b = this.getParentSpaceBounds();
    return b ? Math.max(0, b.xmax - b.xmin) : 0;
  }

  public get _height(): number {
    const b = this.getParentSpaceBounds();
    return b ? Math.max(0, b.ymax - b.ymin) : 0;
  }

  public get totalFrames(): number {
    return this.timeline.totalFrames;
  }

  public getParentSpaceBounds(): Bounds | null {
    const local = this.getLocalBounds();
    if (!local) return null;
    return transformBounds(local, this.matrix);
  }

  public getLocalBounds(): Bounds | null {
    if (this.boundsDirty) {
      this.cachedLocalBounds = computeGroupBounds(this.childrenByDepth.values());
      this.boundsDirty = false;
    }
    return this.cachedLocalBounds;
  }

  public getWorldMatrix(): Matrix2D {
    const chain: Matrix2D[] = [];
    let cur: MovieClip | null = this;
    while (cur && cur._parent) {
      chain.push(cur.matrix);
      cur = cur._parent;
    }
    // Root itself may be at (0,0) or translated
    if (cur) {
      chain.push(cur.matrix);
    }
    let acc: Matrix2D = IDENTITY_MATRIX;
    for (let i = chain.length - 1; i >= 0; i--) {
      acc = multiplyMatrix(acc, chain[i]);
    }
    return acc;
  }

  public localToGlobal(ptObj: any): void {
    if (!ptObj) return;
    const lx = this.rt.num(this.rt.get(ptObj, 'x'));
    const ly = this.rt.num(this.rt.get(ptObj, 'y'));
    const m = this.getWorldMatrix();
    const gx = m[0] * lx + m[2] * ly + m[4];
    const gy = m[1] * lx + m[3] * ly + m[5];
    this.rt.set(ptObj, 'x', gx);
    this.rt.set(ptObj, 'y', gy);
  }

  // ---- Child Lookup (O(1) case-insensitive) ----
  public getChildrenInDepthOrder(): readonly DisplayChild[] {
    if (!this.sortedChildren) {
      this.sortedChildren = Array.from(this.childrenByDepth.values()).sort(
        (a, b) => a.depth - b.depth
      );
    }
    return this.sortedChildren;
  }

  private setChildAtDepth(depth: number, child: DisplayChild): void {
    const prev = this.childrenByDepth.get(depth);
    if (prev && prev !== child && prev.kind === 'mc' && prev.name) {
      const prevKey = prev.name.toLowerCase();
      if (this.childrenByName.get(prevKey) === prev) {
        this.childrenByName.delete(prevKey);
      }
    }
    this.childrenByDepth.set(depth, child);
    if (child.kind === 'mc' && child.name) {
      this.childrenByName.set(child.name.toLowerCase(), child);
    }
    this.sortedChildren = null;
    this.markBoundsDirty();
  }

  private deleteChildAtDepth(depth: number): void {
    const prev = this.childrenByDepth.get(depth);
    if (prev) {
      this.childrenByDepth.delete(depth);
      if (prev.kind === 'mc' && prev.name) {
        const key = prev.name.toLowerCase();
        if (this.childrenByName.get(key) === prev) {
          this.childrenByName.delete(key);
          for (const ch of this.childrenByDepth.values()) {
            if (ch.kind === 'mc' && ch.name && ch.name.toLowerCase() === key) {
              this.childrenByName.set(key, ch);
              break;
            }
          }
        }
      }
      this.sortedChildren = null;
      this.markBoundsDirty();
    }
  }

  private updateChildName(child: DisplayChild, newName: string): void {
    if (!newName || child.name === newName) return;
    if (child.kind === 'mc') {
      if (child.name) {
        const oldKey = child.name.toLowerCase();
        if (this.childrenByName.get(oldKey) === child) {
          this.childrenByName.delete(oldKey);
        }
      }
      child.name = newName;
      this.childrenByName.set(newName.toLowerCase(), child);
    } else {
      child.name = newName;
    }
  }

  public getChildByName(nameLower: string): MovieClip | undefined {
    return this.childrenByName.get(nameLower);
  }

  // ---- Timeline Controls ----
  public play(): void {
    this.playing = true;
  }

  public stop(): void {
    this.playing = false;
  }

  public nextFrame(): void {
    this.playing = false;
    if (this.currentFrame < this.timeline.totalFrames) {
      this.gotoFrame(this.currentFrame + 1, true);
    }
  }

  public prevFrame(): void {
    this.playing = false;
    if (this.currentFrame > 1) {
      this.gotoFrame(this.currentFrame - 1, true);
    }
  }

  public resolveFrameTarget(target: any): number | null {
    if (typeof target === 'number') {
      const f = Math.floor(target);
      return Math.max(1, Math.min(this.timeline.totalFrames, f));
    }
    if (typeof target === 'string') {
      const trimmed = target.trim();
      if (/^\d+$/.test(trimmed)) {
        const f = parseInt(trimmed, 10);
        return Math.max(1, Math.min(this.timeline.totalFrames, f));
      }
      const lbl = this.timeline.labels[trimmed.toLowerCase()];
      if (lbl !== undefined) return lbl;
    }
    return null;
  }

  public gotoAndStop(target: any): void {
    const f = this.resolveFrameTarget(target);
    this.playing = false;
    if (f !== null && f !== this.currentFrame) {
      this.gotoFrame(f, true);
    }
  }

  public gotoAndPlay(target: any): void {
    const f = this.resolveFrameTarget(target);
    this.playing = true;
    if (f !== null && f !== this.currentFrame) {
      this.gotoFrame(f, true);
    }
  }

  /**
   * Reconstructs exact display-list state at `targetFrame` (1..totalFrames),
   * reusing surviving instances and instantiating new ones, then fires frame sounds & actions.
   */
  public gotoFrame(targetFrame: number, runScriptsAndSounds: boolean): void {
    if (this.timeline.totalFrames === 0) {
      this.currentFrame = 1;
      return;
    }
    const clamped = Math.max(1, Math.min(this.timeline.totalFrames, targetFrame));
    if (clamped === this.currentFrame) return;

    // Fast path for single-frame forward step (standard 30Hz playback!)
    // AVM1 order: parent frame actions are queued BEFORE newly placed children's frame-1 actions
    // (e.g. kid frame 2 f_KidSettings sets root=true before shirt/hat f_Shirt/f_Hat read it).
    if (clamped === this.currentFrame + 1) {
      this.currentFrame = clamped;
      const fdata = this.timeline.frames[clamped - 1];
      const created = this.applySingleFrameOps(fdata);
      if (runScriptsAndSounds) {
        this.triggerFrameSoundsAndActions(fdata);
      }
      for (const childMc of created) {
        childMc.initFirstFrame();
      }
      return;
    }

    // General jump (forward >1 or backward): compute exact net op table from frame 1..clamped
    const desired = new Map<number, DesiredOpSpec>();
    for (let f = 1; f <= clamped; f++) {
      const fdata = this.timeline.frames[f - 1];
      for (const op of fdata.ops) {
        const d = op[1] + TIMELINE_DEPTH_OFFSET;
        if (op[0] === 'r') {
          desired.delete(d);
        } else {
          const [, , move, cid, nm, mat, cx, rawClipD, cActs] = op;
          const prev = desired.get(d);
          if (move === 1 && cid === 0 && prev) {
            if (mat) prev.matrix = mat;
            if (cx) prev.cxform = cx;
            if (nm) prev.name = nm;
            if (rawClipD > 0) prev.clipDepth = rawClipD + TIMELINE_DEPTH_OFFSET;
            if (cActs) prev.clipActions = cActs;
          } else if (move === 1 && cid > 0 && prev && prev.charId === cid) {
            if (mat) prev.matrix = mat;
            if (cx) prev.cxform = cx;
            if (nm) prev.name = nm;
            if (rawClipD > 0) prev.clipDepth = rawClipD + TIMELINE_DEPTH_OFFSET;
            if (cActs) prev.clipActions = cActs;
          } else if (cid > 0) {
            desired.set(d, {
              charId: cid,
              name: nm,
              matrix: mat ?? IDENTITY_MATRIX,
              cxform: cx,
              clipDepth: rawClipD > 0 ? rawClipD + TIMELINE_DEPTH_OFFSET : 0,
              clipActions: cActs,
            });
          }
        }
      }
    }

    // Remove timeline-placed children that are no longer present or changed characterId
    for (const ch of this.getChildrenInDepthOrder()) {
      if (!ch.timelinePlaced) continue;
      const spec = desired.get(ch.depth);
      if (!spec || spec.charId !== ch.charId) {
        this.removeChildAtDepth(ch.depth);
      }
    }

    this.currentFrame = clamped;

    // Update surviving children & instantiate newly added children in ascending depth order
    const sortedDepths = Array.from(desired.keys()).sort((a, b) => a - b);
    const newlyCreatedMcs: MovieClip[] = [];
    for (const d of sortedDepths) {
      const spec = desired.get(d)!;
      const existing = this.childrenByDepth.get(d);
      if (existing) {
        if (existing.kind === 'mc') {
          existing.setTimelineMatrix(spec.matrix);
        } else {
          existing.matrix = spec.matrix;
          this.markBoundsDirty();
        }
        existing.cxform = spec.cxform;
        if (spec.name) this.updateChildName(existing, spec.name);
        existing.clipDepth = spec.clipDepth;
      } else {
        const ch = this.rt.instantiateCharacter(
          spec.charId,
          d,
          this,
          spec.name,
          spec.matrix,
          spec.cxform,
          spec.clipDepth,
          spec.clipActions,
          true,
          false // defer child init until all siblings exist!
        );
        if (ch) {
          this.setChildAtDepth(d, ch);
          if (ch.kind === 'mc') newlyCreatedMcs.push(ch);
        }
      }
    }

    // AVM1 order: parent frame actions first, then newly placed children's first-frame actions
    if (runScriptsAndSounds) {
      this.triggerFrameSoundsAndActions(this.timeline.frames[clamped - 1]);
    }

    for (const childMc of newlyCreatedMcs) {
      childMc.initFirstFrame();
    }
  }

  private applySingleFrameOps(fdata: TimelineData['frames'][number]): MovieClip[] {
    const newlyCreatedMcs: MovieClip[] = [];
    for (const op of fdata.ops) {
      const d = op[1] + TIMELINE_DEPTH_OFFSET;
      if (op[0] === 'r') {
        const existing = this.childrenByDepth.get(d);
        if (existing && existing.timelinePlaced) {
          this.removeChildAtDepth(d);
        }
      } else {
        const [, , move, cid, nm, mat, cx, rawClipD, cActs] = op;
        const clipD = rawClipD > 0 ? rawClipD + TIMELINE_DEPTH_OFFSET : 0;
        const existing = this.childrenByDepth.get(d);

        if (move === 1 && existing && (cid === 0 || cid === existing.charId)) {
          if (mat) {
            if (existing.kind === 'mc') existing.setTimelineMatrix(mat);
            else {
              existing.matrix = mat;
              this.markBoundsDirty();
            }
          }
          if (cx) existing.cxform = cx;
          if (nm) this.updateChildName(existing, nm);
          if (clipD !== 0) existing.clipDepth = clipD;
        } else if (cid > 0) {
          if (existing) this.removeChildAtDepth(d);
          const ch = this.rt.instantiateCharacter(
            cid,
            d,
            this,
            nm,
            mat ?? IDENTITY_MATRIX,
            cx,
            clipD,
            cActs,
            true,
            false
          );
          if (ch) {
            this.setChildAtDepth(d, ch);
            if (ch.kind === 'mc') newlyCreatedMcs.push(ch);
          }
        }
      }
    }

    return newlyCreatedMcs;
  }

  public initFirstFrame(): void {
    if (this.clipActions?.load) {
      for (const sid of this.clipActions.load) {
        this.rt.queueAction(sid, this);
      }
    }
    this.gotoFrame(1, true);
  }

  private triggerFrameSoundsAndActions(fdata: TimelineData['frames'][number]): void {
    for (const [sndId, stopFlag, loops] of fdata.s) {
      if (stopFlag === 1) {
        this.rt.assets.stopSoundId(sndId);
      } else {
        this.rt.assets.startSoundId(sndId, loops, 85, 0);
      }
    }
    for (const sid of fdata.a) {
      this.rt.queueAction(sid, this);
    }
  }

  public advancePlayheadRecursive(): void {
    if (this.removed) return;

    // Queue enterFrame handlers (both clipEvent(enterFrame) and dynamic mc.onEnterFrame)
    if (this.clipActions?.enterframe) {
      for (const sid of this.clipActions.enterframe) {
        this.rt.queueAction(sid, this);
      }
    }
    const dynOnEnter = this.props.get('onenterframe');
    if (typeof dynOnEnter === 'function') {
      this.rt.queueDynamicCallback(() => {
        if (!this.removed) dynOnEnter(this, []);
      });
    }

    if (this.playing && this.timeline.totalFrames > 1) {
      const next = this.currentFrame >= this.timeline.totalFrames ? 1 : this.currentFrame + 1;
      this.gotoFrame(next, true);
    }

    // Snapshot children in ascending depth order
    for (const ch of this.getChildrenInDepthOrder()) {
      if (ch.kind === 'mc') {
        ch.advancePlayheadRecursive();
      } else if (ch.kind === 'button') {
        ch.stepButtonAnims();
      }
    }
  }

  // ---- Dynamic MovieClip methods (attachMovie, swapDepths, removeMovieClip) ----
  public attachMovie(exportName: string, newName: string, depth: number): MovieClip | undefined {
    const cid = this.rt.assets.scene.exports[String(exportName).toLowerCase()];
    if (cid === undefined) return undefined;
    const d = Math.floor(this.rt.num(depth));
    if (this.childrenByDepth.has(d)) {
      this.removeChildAtDepth(d);
    }
    const ch = this.rt.instantiateCharacter(
      cid,
      d,
      this,
      String(newName),
      [...IDENTITY_MATRIX],
      null,
      0,
      null,
      false,
      false
    );
    if (ch && ch.kind === 'mc') {
      this.setChildAtDepth(d, ch);
      // Parent setup assigns shirt_type/hat_type/skin_type immediately after
      // attachMovie. Defer frame-1 scripts until those properties exist.
      this.rt.queueDynamicCallback(() => {
        if (!ch.removed && ch.currentFrame === 0) {
          const exportKey = String(exportName).toLowerCase();
          if (
            exportKey === 'kid' ||
            exportKey === 'boss1' ||
            exportKey === 'sunchips' ||
            exportKey === 'dude'
          ) {
            ch.props.set('root', true);
          }
          ch.initFirstFrame();
        }
      });
      return ch;
    }
    return undefined;
  }

  public swapDepths(target: any): void {
    if (!this._parent || this.removed) return;
    const parent = this._parent;
    const newDepth =
      target instanceof MovieClip ? target.depth : Math.floor(this.rt.num(target));
    if (newDepth === this.depth) return;

    const oldDepth = this.depth;
    const other = parent.childrenByDepth.get(newDepth);
    parent.childrenByDepth.delete(oldDepth);
    if (other) {
      other.depth = oldDepth;
      parent.childrenByDepth.set(oldDepth, other);
    }
    this.depth = newDepth;
    this.timelinePlaced = false;
    parent.childrenByDepth.set(newDepth, this);
    parent.sortedChildren = null;
    parent.markBoundsDirty();
  }

  public removeChildAtDepth(depth: number): void {
    const ch = this.childrenByDepth.get(depth);
    if (!ch) return;
    this.deleteChildAtDepth(depth);
    if (ch.kind === 'mc') {
      ch.markRemovedRecursive();
    }
  }

  public markRemovedRecursive(): void {
    this.removed = true;
    for (const ch of this.childrenByDepth.values()) {
      if (ch.kind === 'mc') ch.markRemovedRecursive();
    }
  }

  // ---- Canvas 2D Rendering & Vector Masking ----
  public render(
    ctx: CanvasRenderingContext2D,
    parentCx: CxForm,
    assets: SwfAssets,
    parentWorld: Matrix2D = IDENTITY_MATRIX,
    renderDepth = 0,
    state: RenderState = { scale: 1, alpha: -1 }
  ): void {
    if (!this._visible || this.removed) return;

    const cxSlotBase = renderDepth * 3;
    let myCx = concatCxFormInto(cxSlotBase, parentCx, this.cxform);
    if (this.scriptCxform) {
      myCx = concatCxFormInto(cxSlotBase + 1, myCx, this.scriptCxform);
    }
    if (this._alphaVal !== 100) {
      myCx = scaleAlphaCxFormInto(cxSlotBase + 2, myCx, this._alphaVal);
    }
    if (myCx[3] + myCx[7] <= 0) return;

    const world = composeRenderMatrix(renderDepth, parentWorld, this.matrix);
    const selfAlpha = Math.max(0, Math.min(1, (myCx[3] + myCx[7]) / 256));
    let activeClipEndDepth: number | null = null;
    let beforeCalled = false;

    for (const ch of this.getChildrenInDepthOrder()) {
      if (activeClipEndDepth !== null && ch.depth > activeClipEndDepth) {
        ctx.restore();
        state.alpha = -1;
        activeClipEndDepth = null;
      }

      if (ch.clipDepth !== 0) {
        // Mask layer! Only clip if mask actually has vector geometry on its current frame
        // (Remember DefineSprite_49 frame 1 is intentionally empty to mean NO CLIP!)
        const combined = buildMaskPath(ch, assets);
        if (combined) {
          if (activeClipEndDepth !== null) {
            ctx.restore();
          }
          const s = state.scale;
          ctx.save();
          ctx.setTransform(
            world[0] * s,
            world[1] * s,
            world[2] * s,
            world[3] * s,
            world[4] * s,
            world[5] * s
          );
          ctx.clip(combined, 'evenodd');
          state.alpha = -1;
          activeClipEndDepth = ch.clipDepth;
        }
        continue;
      }

      if (!beforeCalled && this.onBeforeRender) {
        beforeCalled = true;
        this.onBeforeRender(ctx, world, state.scale, selfAlpha);
        state.alpha = -1;
      }

      renderDisplayChild(ctx, ch, myCx, assets, world, renderDepth + 1, state);
    }

    if (this.onAfterRender) {
      this.onAfterRender(ctx, world, state.scale, selfAlpha);
      state.alpha = -1;
    }

    if (activeClipEndDepth !== null) {
      ctx.restore();
      state.alpha = -1;
    }
  }
}

function renderDisplayChild(
  ctx: CanvasRenderingContext2D,
  ch: DisplayChild,
  parentCx: CxForm,
  assets: SwfAssets,
  parentWorld: Matrix2D,
  renderDepth: number,
  state: RenderState
): void {
  if (ch.kind === 'mc') {
    ch.render(ctx, parentCx, assets, parentWorld, renderDepth, state);
    return;
  }

  if (ch.kind === 'shape') {
    const meta = assets.scene.shapes[String(ch.charId)];
    if (!meta) return;

    const cx = concatCxFormInto(renderDepth * 3, parentCx, ch.cxform);
    const alpha = Math.max(0, Math.min(1, (cx[3] + cx[7]) / 256));
    if (alpha <= 0.002) return;

    const [w, h, dx, dy] = meta;
    const world = composeRenderMatrix(renderDepth, parentWorld, ch.matrix);
    if (
      !intersectsStage(
        world,
        dx,
        dy,
        dx + w,
        dy + h,
        assets.scene.stageWidth,
        assets.scene.stageHeight
      )
    ) {
      return;
    }

    const s = state.scale;
    const worldScaleX = Math.hypot(world[0], world[1]);
    const worldScaleY = Math.hypot(world[2], world[3]);
    const targetW = w * worldScaleX * s;
    const targetH = h * worldScaleY * s;

    const bmp = isIdentityRgbCxForm(cx)
      ? assets.getRasterizedShape(ch.charId, targetW, targetH)
      : assets.getTintedShape(ch.charId, targetW, targetH, cx);
    if (!bmp) return;

    ctx.setTransform(
      world[0] * s,
      world[1] * s,
      world[2] * s,
      world[3] * s,
      world[4] * s,
      world[5] * s
    );
    if (state.alpha !== alpha) {
      ctx.globalAlpha = alpha;
      state.alpha = alpha;
    }
    ctx.drawImage(bmp, dx, dy, w, h);
    return;
  }

  if (ch.kind === 'button') {
    const cx = concatCxFormInto(renderDepth * 3, parentCx, ch.cxform);
    const world = composeRenderMatrix(renderDepth, parentWorld, ch.matrix);
    for (const sub of ch.getActiveChildren()) {
      renderDisplayChild(ctx, sub, cx, assets, world, renderDepth + 1, state);
    }
    return;
  }

  if (ch.kind === 'edittext') {
    const parentMc = ch._parent;
    if (!parentMc) return;
    const val = parentMc.rt.resolveVariablePath(parentMc, ch.data.varName);
    if (val === undefined || val === null || val === '') return;

    const cx = concatCxFormInto(renderDepth * 3, parentCx, ch.cxform);
    const alpha = Math.max(0, Math.min(1, (cx[3] + cx[7]) / 256));
    if (alpha <= 0.002) return;

    const [xmin, ymin, xmax] = ch.data.bounds;
    const world = composeRenderMatrix(renderDepth, parentWorld, ch.matrix);
    if (
      !intersectsStage(
        world,
        xmin,
        ymin,
        xmax,
        ch.data.bounds[3],
        assets.scene.stageWidth,
        assets.scene.stageHeight
      )
    ) {
      return;
    }
    const s = state.scale;
    ctx.setTransform(
      world[0] * s,
      world[1] * s,
      world[2] * s,
      world[3] * s,
      world[4] * s,
      world[5] * s
    );
    if (state.alpha !== alpha) {
      ctx.globalAlpha = alpha;
      state.alpha = alpha;
    }
    ctx.font = `900 ${ch.data.fontHeight}px Impact, "Arial Black", sans-serif`;
    ctx.fillStyle = ch.data.color;
    ctx.strokeStyle = '#000000';
    ctx.lineWidth = Math.max(2, ch.data.fontHeight * 0.12);
    const textStr = String(val);
    let tx = xmin + 2;
    if (ch.data.align === 2) {
      ctx.textAlign = 'center';
      tx = (xmin + xmax) * 0.5;
    } else if (ch.data.align === 1) {
      ctx.textAlign = 'right';
      tx = xmax - 2;
    } else {
      ctx.textAlign = 'left';
    }
    const ty = ymin + ch.data.fontHeight * 0.88;
    ctx.strokeText(textStr, tx, ty);
    ctx.fillText(textStr, tx, ty);
  }
}

function collectMaskPaths(
  ch: DisplayChild,
  accMat: Matrix2D,
  assets: SwfAssets,
  out: Array<{ path: Path2D; mat: Matrix2D }>
): void {
  const m = multiplyMatrix(accMat, ch.matrix);
  if (ch.kind === 'shape') {
    const p = assets.getMaskPath(ch.charId);
    if (p) out.push({ path: p, mat: m });
  } else if (ch.kind === 'mc') {
    for (const sub of ch.childrenByDepth.values()) {
      collectMaskPaths(sub, m, assets, out);
    }
  }
}

function buildMaskPath(
  maskChild: DisplayChild,
  assets: SwfAssets
): Path2D | null {
  const parts: Array<{ path: Path2D; mat: Matrix2D }> = [];
  collectMaskPaths(maskChild, IDENTITY_MATRIX, assets, parts);
  if (parts.length === 0) return null;

  const combined = new Path2D();
  for (const part of parts) {
    const domMat = new DOMMatrix([
      part.mat[0],
      part.mat[1],
      part.mat[2],
      part.mat[3],
      part.mat[4],
      part.mat[5],
    ]);
    combined.addPath(part.path, domMat);
  }
  return combined;
}

// ---- Hit Testing for DefineButton2 ----
export function hitTestButtonsRecursive(
  mc: MovieClip,
  worldMat: Matrix2D,
  stageX: number,
  stageY: number,
  found: ButtonLeaf[]
): void {
  if (!mc._visible || mc.removed) return;
  const myWorld = multiplyMatrix(worldMat, mc.matrix);
  for (const ch of mc.getChildrenInDepthOrder()) {
    if (ch.clipDepth !== 0) continue;
    if (ch.kind === 'mc') {
      hitTestButtonsRecursive(ch, myWorld, stageX, stageY, found);
    } else if (ch.kind === 'button') {
      const btnWorld = multiplyMatrix(myWorld, ch.matrix);
      const inv = invertMatrix(btnWorld);
      if (!inv) continue;
      const lx = inv[0] * stageX + inv[2] * stageY + inv[4];
      const ly = inv[1] * stageX + inv[3] * stageY + inv[5];
      const bounds = computeGroupBounds(ch.getHitChildren());
      if (bounds && lx >= bounds.xmin && lx <= bounds.xmax && ly >= bounds.ymin && ly <= bounds.ymax) {
        found.push(ch);
      }
    }
  }
}

function transformBounds(b: Bounds, m: Matrix2D): Bounds {
  const a = m[0];
  const b1 = m[1];
  const c = m[2];
  const d = m[3];
  const tx = m[4];
  const ty = m[5];
  const x1 = a * b.xmin + c * b.ymin + tx;
  const y1 = b1 * b.xmin + d * b.ymin + ty;
  const x2 = a * b.xmax + c * b.ymin + tx;
  const y2 = b1 * b.xmax + d * b.ymin + ty;
  const x3 = a * b.xmin + c * b.ymax + tx;
  const y3 = b1 * b.xmin + d * b.ymax + ty;
  const x4 = a * b.xmax + c * b.ymax + tx;
  const y4 = b1 * b.xmax + d * b.ymax + ty;
  return {
    xmin: Math.min(x1, x2, x3, x4),
    ymin: Math.min(y1, y2, y3, y4),
    xmax: Math.max(x1, x2, x3, x4),
    ymax: Math.max(y1, y2, y3, y4),
  };
}

function computeGroupBounds(children: Iterable<DisplayChild>): Bounds | null {
  let xmin = Infinity;
  let ymin = Infinity;
  let xmax = -Infinity;
  let ymax = -Infinity;
  let any = false;
  for (const ch of children) {
    if (ch.clipDepth !== 0) continue;
    const lb = ch.getLocalBounds();
    if (!lb) continue;
    const tb = transformBounds(lb, ch.matrix);
    if (tb.xmin < xmin) xmin = tb.xmin;
    if (tb.ymin < ymin) ymin = tb.ymin;
    if (tb.xmax > xmax) xmax = tb.xmax;
    if (tb.ymax > ymax) ymax = tb.ymax;
    any = true;
  }
  return any ? { xmin, ymin, xmax, ymax } : null;
}
