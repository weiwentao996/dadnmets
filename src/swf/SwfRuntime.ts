import { COMPILED_SCRIPTS } from './compiledScripts';
import { GatlingWeapon } from '../game/GatlingWeapon';
import {
  ButtonLeaf,
  DisplayChild,
  EditTextLeaf,
  hitTestButtonsRecursive,
  MovieClip,
  RenderState,
  ShapeLeaf,
} from './MovieClip';
import { AsSoundObject, SwfAssets } from './SwfAssets';
import { CxForm, IDENTITY_CXFORM, IDENTITY_MATRIX, Matrix2D } from './SwfTypes';

class AsObject {
  public readonly props = new Map<string, any>();
}

class AsColorObject {
  constructor(
    private readonly target: any,
    private readonly rt: SwfRuntime
  ) {}

  public setTransform(tf: any): void {
    if (!(this.target instanceof MovieClip) || !tf) return;
    const ra = this.rt.num(this.rt.get(tf, 'ra') ?? 100);
    const ga = this.rt.num(this.rt.get(tf, 'ga') ?? 100);
    const ba = this.rt.num(this.rt.get(tf, 'ba') ?? 100);
    const aa = this.rt.num(this.rt.get(tf, 'aa') ?? 100);
    const rb = this.rt.num(this.rt.get(tf, 'rb') ?? 0);
    const gb = this.rt.num(this.rt.get(tf, 'gb') ?? 0);
    const bb = this.rt.num(this.rt.get(tf, 'bb') ?? 0);
    const ab = this.rt.num(this.rt.get(tf, 'ab') ?? 0);
    this.target.scriptCxform = [
      Math.round((ra * 256) / 100),
      Math.round((ga * 256) / 100),
      Math.round((ba * 256) / 100),
      Math.round((aa * 256) / 100),
      Math.round(rb),
      Math.round(gb),
      Math.round(bb),
      Math.round(ab),
    ];
  }
}

/**
 * Complete Flash 6 ActionScript 1.0 + 30Hz Timeline Engine coordinator.
 */
export class SwfRuntime {
  public readonly assets = new SwfAssets();
  public root!: MovieClip;
  public paused = false;

  private readonly canvas: HTMLCanvasElement;
  private readonly ctx: CanvasRenderingContext2D;
  private renderScale = 1;

  private actionScripts: number[] = [];
  private actionTargets: Array<MovieClip | null> = [];
  private actionCallbacks: Array<(() => void) | null> = [];
  private actionHead = 0;
  private flushingActions = false;
  private readonly renderState: RenderState = { scale: 1, alpha: -1 };
  private readonly rootWorldMatrix: Matrix2D = [1, 0, 0, 1, 0, 0];

  private pressedCodes = new Set<string>();
  private hoveredButton: ButtonLeaf | null = null;
  private rafId = 0;
  private lastTime = 0;
  private accumulator = 0;
  private needsRender = true;
  private readonly gatling: GatlingWeapon;

  public readonly Math = {
    abs: (x: any) => Math.abs(this.num(x)),
    sin: (x: any) => Math.sin(this.num(x)),
    cos: (x: any) => Math.cos(this.num(x)),
    atan2: (y: any, x: any) => Math.atan2(this.num(y), this.num(x)),
    sqrt: (x: any) => Math.sqrt(this.num(x)),
    floor: (x: any) => Math.floor(this.num(x)),
    ceil: (x: any) => Math.ceil(this.num(x)),
    round: (x: any) => Math.round(this.num(x)),
    min: (a: any, b: any) => Math.min(this.num(a), this.num(b)),
    max: (a: any, b: any) => Math.max(this.num(a), this.num(b)),
    random: () => Math.random(),
    pi: Math.PI,
  };

  public readonly Key = {
    isdown: (keyCode: any): boolean => {
      const code = this.num(keyCode) | 0;
      if (code === 37) return this.pressedCodes.has('ArrowLeft');
      if (code === 38) return this.pressedCodes.has('ArrowUp');
      if (code === 39) return this.pressedCodes.has('ArrowRight');
      if (code === 40) return this.pressedCodes.has('ArrowDown');
      if (code === 65) return this.pressedCodes.has('KeyA');
      if (code === 83) return this.pressedCodes.has('KeyS');
      if (code === 81) return this.pressedCodes.has('KeyQ');
      if (code === 32) return this.pressedCodes.has('Space');
      return false;
    },
  };

  constructor(canvas: HTMLCanvasElement) {
    this.canvas = canvas;
    const ctx = canvas.getContext('2d', {
      alpha: false,
      desynchronized: true,
    });
    if (!ctx) throw new Error('Failed to get 2D context');
    this.ctx = ctx;
    this.setupHiDpiCanvas();
    this.bindInputEvents();
    this.gatling = new GatlingWeapon(this);
  }

  private setupHiDpiCanvas(): void {
    const dpr = typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1;
    const isDesktop =
      typeof window !== 'undefined' &&
      new URLSearchParams(window.location.search).has('desktop');
    // The SWF runs at 30Hz; avoid paying for a Retina-sized buffer that cannot
    // reveal any additional animation detail.
    this.renderScale = Math.min(isDesktop ? 1.5 : 2, Math.max(1.25, 1.25 * dpr));
    this.canvas.width = Math.round(640 * this.renderScale);
    this.canvas.height = Math.round(480 * this.renderScale);
    this.ctx.imageSmoothingEnabled = true;
    this.ctx.imageSmoothingQuality = isDesktop ? 'medium' : 'high';
  }

  public async start(): Promise<void> {
    this.drawLoadingScreen(0);
    await this.assets.loadAll((pct) => this.drawLoadingScreen(pct));
    this.resetMovie();

    const fixedDt = 1 / this.assets.scene.fps;
    this.lastTime = performance.now();
    const loop = (now: number) => {
      const dt = Math.min(0.1, (now - this.lastTime) / 1000);
      this.lastTime = now;

      let stepped = false;
      if (!this.paused) {
        this.accumulator += dt;
        while (this.accumulator >= fixedDt) {
          this.stepTick();
          this.accumulator -= fixedDt;
          stepped = true;
        }
      }

      // The source movie is 30fps. Redrawing on every 60/120/144Hz rAF only
      // repeats identical pixels and is the dominant cost on high-refresh PCs.
      if (stepped || this.needsRender) {
        this.needsRender = false;
        this.renderFrame();
      }
      this.rafId = requestAnimationFrame(loop);
    };
    this.rafId = requestAnimationFrame(loop);
  }

  public resetMovie(): void {
    void this.rafId;
    this.assets.stopAllSounds();
    this.gatling.reset();
    this.actionScripts.length = 0;
    this.actionTargets.length = 0;
    this.actionCallbacks.length = 0;
    this.actionHead = 0;
    this.hoveredButton = null;
    this.needsRender = true;
    this.root = new MovieClip(
      0,
      0,
      null,
      '_root',
      [...IDENTITY_MATRIX],
      null,
      this.assets.scene.root,
      this
    );
    this.root.initFirstFrame();
    this.flushActions();
  }

  /** Jump straight into gameplay (skipping preloader & intro logos if desired) */
  public skipToLevel1(): void {
    this.assets.unlockAudio();
    if (!this.root) return;
    if (this.root.currentFrame < 3) {
      this.assets.stopAllSounds();
      this.root.gotoAndStop('level1');
      this.flushActions();
    }
  }

  private stepTick(): void {
    this.root.advancePlayheadRecursive();
    this.flushActions();
    if (this.hoveredButton && this.hoveredButton._parent.removed) {
      this.hoveredButton.hovered = false;
      this.hoveredButton.pressed = false;
      this.hoveredButton = null;
      this.canvas.style.cursor = 'default';
    }
    this.gatling.update(this.pressedCodes.has('Space'));
  }

  public queueAction(scriptId: number, mc: MovieClip): void {
    this.actionScripts.push(scriptId);
    this.actionTargets.push(mc);
    this.actionCallbacks.push(null);
  }

  public queueDynamicCallback(cb: () => void): void {
    this.actionScripts.push(-1);
    this.actionTargets.push(null);
    this.actionCallbacks.push(cb);
  }

  public flushActions(): void {
    if (this.flushingActions) return;
    this.flushingActions = true;
    let guard = 0;
    try {
      while (this.actionHead < this.actionScripts.length && guard < 20000) {
        const idx = this.actionHead++;
        const scriptId = this.actionScripts[idx];
        if (scriptId >= 0) {
          const mc = this.actionTargets[idx];
          if (mc && !mc.removed) {
            const fn = COMPILED_SCRIPTS[scriptId];
            if (fn) fn(this, mc, mc);
          }
        } else {
          const cb = this.actionCallbacks[idx];
          if (cb) cb();
        }
        guard++;
      }
    } finally {
      this.actionScripts.length = 0;
      this.actionTargets.length = 0;
      this.actionCallbacks.length = 0;
      this.actionHead = 0;
      this.flushingActions = false;
    }
  }

  private renderFrame(): void {
    const { stageWidth, stageHeight, bgColor } = this.assets.scene;
    const s = this.renderScale;
    this.ctx.setTransform(s, 0, 0, s, 0, 0);
    this.ctx.globalAlpha = 1;
    this.ctx.fillStyle = bgColor;
    this.ctx.fillRect(0, 0, stageWidth, stageHeight);

    const shake = this.gatling.getShakeOffset();
    this.rootWorldMatrix[4] = shake.x;
    this.rootWorldMatrix[5] = shake.y;
    this.renderState.scale = s;
    this.renderState.alpha = 1;
    this.root.render(
      this.ctx,
      IDENTITY_CXFORM,
      this.assets,
      this.rootWorldMatrix,
      0,
      this.renderState
    );

    this.ctx.setTransform(s, 0, 0, s, shake.x * s, shake.y * s);
    this.ctx.globalAlpha = 1;
    this.gatling.render(this.ctx);

    if (this.paused) {
      this.ctx.setTransform(s, 0, 0, s, 0, 0);
      this.ctx.globalAlpha = 1;
      this.ctx.fillStyle = 'rgba(10, 10, 18, 0.65)';
      this.ctx.fillRect(0, 0, stageWidth, stageHeight);
      this.ctx.fillStyle = '#facc15';
      this.ctx.font = '900 40px sans-serif';
      this.ctx.textAlign = 'center';
      this.ctx.fillText('PAUSED', stageWidth / 2, stageHeight / 2 - 10);
      this.ctx.fillStyle = '#f8fafc';
      this.ctx.font = '15px sans-serif';
      this.ctx.fillText('按 P 或 Esc 继续游戏', stageWidth / 2, stageHeight / 2 + 28);
    }
  }

  private drawLoadingScreen(pct: number): void {
    this.ctx.setTransform(this.renderScale, 0, 0, this.renderScale, 0, 0);
    this.ctx.fillStyle = '#121218';
    this.ctx.fillRect(0, 0, 640, 480);
    this.ctx.fillStyle = '#facc15';
    this.ctx.font = '900 32px sans-serif';
    this.ctx.textAlign = 'center';
    this.ctx.fillText('狂扁小朋友 · 原生动画引擎加载中', 320, 210);
    this.ctx.fillStyle = '#27273a';
    this.ctx.fillRect(170, 240, 300, 14);
    this.ctx.fillStyle = '#a855f7';
    this.ctx.fillRect(172, 242, 296 * Math.max(0, Math.min(1, pct)), 10);
    this.ctx.fillStyle = '#94a3b8';
    this.ctx.font = '13px sans-serif';
    this.ctx.fillText(`${Math.round(pct * 100)}% (1,194 矢量元件 + 568 帧脚本 + 74 音效)`, 320, 282);
    this.ctx.textAlign = 'left';
  }

  // ---- Character Factory ----
  public instantiateCharacter(
    charId: number,
    depth: number,
    parent: MovieClip | null,
    name: string,
    matrix: Matrix2D,
    cxform: CxForm | null,
    clipDepth: number,
    clipActions: Record<string, number[]> | null,
    timelinePlaced: boolean,
    autoInitMc = true
  ): DisplayChild | null {
    const key = String(charId);
    const spTl = this.assets.scene.sprites[key];
    if (spTl) {
      const mc = new MovieClip(charId, depth, parent, name, matrix, cxform, spTl, this);
      mc.clipDepth = clipDepth;
      mc.clipActions = clipActions;
      mc.timelinePlaced = timelinePlaced;
      if (autoInitMc) {
        mc.initFirstFrame();
      }
      return mc;
    }

    const shapeMeta = this.assets.scene.shapes[key];
    if (shapeMeta) {
      const sh = new ShapeLeaf(charId, depth, parent, matrix, cxform, shapeMeta);
      sh.clipDepth = clipDepth;
      sh.name = name;
      sh.timelinePlaced = timelinePlaced;
      return sh;
    }

    const btnData = this.assets.scene.buttons[key];
    if (btnData && parent) {
      const btn = new ButtonLeaf(charId, depth, parent, matrix, cxform, btnData, this);
      btn.clipDepth = clipDepth;
      btn.name = name;
      btn.timelinePlaced = timelinePlaced;
      return btn;
    }

    const etData = this.assets.scene.editTexts[key];
    if (etData) {
      const et = new EditTextLeaf(charId, depth, parent, matrix, cxform, etData);
      et.clipDepth = clipDepth;
      et.name = name;
      et.timelinePlaced = timelinePlaced;
      return et;
    }

    return null;
  }

  // ---- Input & Interactive SWF Buttons ----
  private bindInputEvents(): void {
    window.addEventListener('keydown', (e) => {
      this.assets.unlockAudio();
      if (e.code.startsWith('Arrow') || e.code === 'Space') {
        e.preventDefault();
      }
      if (e.code === 'KeyG') {
        e.preventDefault();
        if (!e.repeat && this.assets.ready) {
          this.gatling.toggle();
        }
        return;
      }
      if (e.code === 'KeyP' || e.code === 'Escape') {
        this.paused = !this.paused;
        this.needsRender = true;
        return;
      }
      this.pressedCodes.add(e.code);
    });

    window.addEventListener('keyup', (e) => {
      this.pressedCodes.delete(e.code);
    });

    window.addEventListener('blur', () => {
      this.pressedCodes.clear();
    });

    const getStageCoords = (e: PointerEvent) => {
      const rect = this.canvas.getBoundingClientRect();
      const sx = ((e.clientX - rect.left) / rect.width) * 640;
      const sy = ((e.clientY - rect.top) / rect.height) * 480;
      return { sx, sy };
    };

    this.canvas.addEventListener('pointermove', (e) => {
      if (!this.assets.ready || !this.root) return;
      const { sx, sy } = getStageCoords(e);
      const hits: ButtonLeaf[] = [];
      hitTestButtonsRecursive(this.root, IDENTITY_MATRIX, sx, sy, hits);
      const topBtn = hits.length > 0 ? hits[hits.length - 1] : null;
      this.canvas.style.cursor = topBtn ? 'pointer' : 'default';

      if (topBtn !== this.hoveredButton) {
        if (this.hoveredButton) {
          this.hoveredButton.hovered = false;
          this.hoveredButton.pressed = false;
          this.runButtonActions(this.hoveredButton, 'rollout');
        }
        this.hoveredButton = topBtn;
        if (topBtn) {
          topBtn.hovered = true;
          this.runButtonActions(topBtn, 'rollover');
        }
        this.flushActions();
        this.needsRender = true;
      }
    });

    this.canvas.addEventListener('pointerdown', (e) => {
      this.assets.unlockAudio();
      if (!this.assets.ready || !this.root) return;
      const { sx, sy } = getStageCoords(e);
      const hits: ButtonLeaf[] = [];
      hitTestButtonsRecursive(this.root, IDENTITY_MATRIX, sx, sy, hits);
      const topBtn = hits.length > 0 ? hits[hits.length - 1] : null;
      if (topBtn) {
        topBtn.pressed = true;
        this.runButtonActions(topBtn, 'press');
        this.flushActions();
        this.needsRender = true;
      }
    });

    window.addEventListener('pointerup', () => {
      if (this.hoveredButton && this.hoveredButton.pressed) {
        this.hoveredButton.pressed = false;
        this.runButtonActions(this.hoveredButton, 'release');
        this.flushActions();
        this.needsRender = true;
      }
    });
  }

  private runButtonActions(btn: ButtonLeaf, ev: string): void {
    const sids = btn.data.actions[ev];
    if (!sids || !btn._parent || btn._parent.removed) return;
    for (const sid of sids) {
      const fn = COMPILED_SCRIPTS[sid];
      if (fn) fn(this, btn._parent, btn._parent);
    }
  }

  // ================= AVM1 (SWF 6) Runtime Helpers =================

  /** SWF 6 numeric conversion: undefined / null / NaN -> 0 */
  public num(v: any): number {
    if (typeof v === 'number') return Number.isFinite(v) ? v : 0;
    if (v === undefined || v === null || v === false || v === '') return 0;
    if (v === true) return 1;
    const n = Number(v);
    return Number.isFinite(n) ? n : 0;
  }

  public toInt(v: any): number {
    return Math.trunc(this.num(v));
  }

  public bool(v: any): boolean {
    if (typeof v === 'boolean') return v;
    if (typeof v === 'number') return v !== 0 && !Number.isNaN(v);
    if (v === undefined || v === null || v === '') return false;
    return true;
  }

  public add(a: any, b: any): any {
    if (typeof a === 'string' || typeof b === 'string') {
      return String(a ?? '') + String(b ?? '');
    }
    return this.num(a) + this.num(b);
  }

  public eq(a: any, b: any): boolean {
    if ((a === undefined || a === null) && (b === undefined || b === null)) return true;
    if (a instanceof MovieClip && a.removed) a = undefined;
    if (b instanceof MovieClip && b.removed) b = undefined;
    if ((a === undefined || a === null) && (b === undefined || b === null)) return true;
    // eslint-disable-next-line eqeqeq
    return a == b;
  }

  public random(n: any): number {
    const max = Math.floor(this.num(n));
    return max <= 0 ? 0 : Math.floor(Math.random() * max);
  }

  public trace(_msg?: any): void {
    // Silent in production; enable for debugging if needed
  }

  public getURL(_url: any): void {
    // External 2005 links suppressed inside local canvas port
  }

  public stopAllSounds(): void {
    this.assets.stopAllSounds();
  }

  public asMc(v: any): MovieClip | null {
    return v instanceof MovieClip && !v.removed ? v : null;
  }

  public createObject(): AsObject {
    return new AsObject();
  }

  public createSound(_owner?: any): AsSoundObject {
    return new AsSoundObject(this.assets);
  }

  public createColor(target: any): AsColorObject {
    return new AsColorObject(target, this);
  }

  public removeMovieClip(target: any): void {
    if (!(target instanceof MovieClip) || !target._parent || target.removed) return;
    // Match Flash 6 rule: only remove positive/zero AS depths (>= 0)
    if (target.depth >= 0) {
      target._parent.removeChildAtDepth(target.depth);
    }
  }

  public resolveTarget(baseMc: MovieClip, spec: any): MovieClip | null {
    if (spec instanceof MovieClip) return spec.removed ? null : spec;
    if (typeof spec !== 'string') return null;
    const path = spec.trim();
    if (!path) return baseMc;

    if (path === '_root' || path === '/') return this.root;
    let cur: MovieClip | null = path.startsWith('/') ? this.root : baseMc;
    const parts = path.replace(/^\//, '').split(/[./]/);
    for (const rawPart of parts) {
      if (!cur) return null;
      const p = rawPart.toLowerCase();
      if (!p || p === 'this') continue;
      if (p === '_root') cur = this.root;
      else if (p === '_parent' || p === '..') cur = cur._parent;
      else cur = cur.getChildByName(p) ?? this.asMc(cur.props.get(p));
    }
    return cur;
  }

  public resolveVariablePath(baseMc: MovieClip, varPath: string): any {
    if (!varPath) return '';
    const parts = varPath.split('.');
    let cur: any = baseMc;
    for (let i = 0; i < parts.length; i++) {
      const p = parts[i].toLowerCase();
      if (i === 0 && p === '_root') {
        cur = this.root;
      } else {
        cur = this.get(cur, p);
      }
      if (cur === undefined || cur === null) return '';
    }
    return cur;
  }

  public initVar(obj: any, prop: string): void {
    const key = String(prop).toLowerCase();
    if (obj instanceof MovieClip && !obj.props.has(key)) {
      obj.props.set(key, undefined);
    }
  }

  public defFunc(
    obj: any,
    nameLower: string,
    fn: (recvMc: any, args: any[]) => any
  ): void {
    if (obj instanceof MovieClip || obj instanceof AsObject) {
      obj.props.set(nameLower.toLowerCase(), fn);
    }
  }

  public get(obj: any, propRaw: any): any {
    if (obj === undefined || obj === null) return undefined;
    const key = String(propRaw).toLowerCase();

    if (obj instanceof MovieClip) {
      if (obj.removed) return undefined;
      switch (key) {
        case '_x':
          return obj._x;
        case '_y':
          return obj._y;
        case '_xscale':
          return obj._xscale;
        case '_yscale':
          return obj._yscale;
        case '_rotation':
          return obj._rotation;
        case '_alpha':
          return obj._alpha;
        case '_visible':
          return obj._visible;
        case '_width':
          return obj._width;
        case '_height':
          return obj._height;
        case '_currentframe':
          return obj.currentFrame;
        case '_totalframes':
          return obj.totalFrames;
        case '_parent':
          return obj._parent ?? undefined;
        case '_root':
          return this.root;
        case '_quality':
          return 'MEDIUM';
      }
      const child = obj.getChildByName(key);
      if (child) return child;
      if (obj.props.has(key)) {
        const val = obj.props.get(key);
        if (val instanceof MovieClip && val.removed) return undefined;
        return val;
      }
      return undefined;
    }

    if (obj instanceof AsObject) {
      return obj.props.get(key);
    }

    return obj[key] ?? obj[propRaw];
  }

  public set(obj: any, propRaw: any, val: any): any {
    if (obj === undefined || obj === null) return val;
    const key = String(propRaw).toLowerCase();

    if (obj instanceof MovieClip) {
      if (obj.removed) return val;
      switch (key) {
        case '_x':
          obj._x = this.num(val);
          return val;
        case '_y':
          obj._y = this.num(val);
          return val;
        case '_xscale':
          obj._xscale = this.num(val);
          return val;
        case '_yscale':
          obj._yscale = this.num(val);
          return val;
        case '_rotation':
          obj._rotation = this.num(val);
          return val;
        case '_alpha':
          obj._alpha = this.num(val);
          return val;
        case '_visible':
          obj._visible = this.bool(val);
          return val;
        case '_quality':
          return val;
      }
      obj.props.set(key, val);
      return val;
    }

    if (obj instanceof AsObject) {
      obj.props.set(key, val);
      return val;
    }

    obj[key] = val;
    return val;
  }

  public updateProp(obj: any, propRaw: any, op: string, rhs: any): any {
    const cur = this.get(obj, propRaw);
    let next: any;
    if (op === '+=') next = this.add(cur, rhs);
    else if (op === '-=') next = this.num(cur) - this.num(rhs);
    else if (op === '*=') next = this.num(cur) * this.num(rhs);
    else if (op === '/=') next = this.num(cur) / this.num(rhs);
    else if (op === '%=') next = this.num(cur) % this.num(rhs);
    else next = rhs;
    this.set(obj, propRaw, next);
    return next;
  }

  public incProp(obj: any, propRaw: any, delta: number, isPost: boolean): number {
    const cur = this.num(this.get(obj, propRaw));
    const next = cur + delta;
    this.set(obj, propRaw, next);
    return isPost ? cur : next;
  }

  public postIncLocal(getter: () => any, setter: (v: number) => void, delta: number): number {
    const cur = this.num(getter());
    setter(cur + delta);
    return cur;
  }

  public call(scopeMc: any, fnNameRaw: string, args: any[]): any {
    return this.callProp(scopeMc, fnNameRaw, args);
  }

  public callFn(fnVal: any, recv: any, args: any[]): any {
    if (typeof fnVal === 'function') {
      return fnVal(recv, args);
    }
    return undefined;
  }

  public callProp(obj: any, propRaw: any, args: any[]): any {
    if (obj === undefined || obj === null) return undefined;
    const key = String(propRaw).toLowerCase();

    if (obj instanceof MovieClip) {
      if (obj.removed) return undefined;
      switch (key) {
        case 'gotoandstop':
          obj.gotoAndStop(args[0]);
          return undefined;
        case 'gotoandplay':
          obj.gotoAndPlay(args[0]);
          return undefined;
        case 'play':
          obj.play();
          return undefined;
        case 'stop':
          obj.stop();
          return undefined;
        case 'nextframe':
          obj.nextFrame();
          return undefined;
        case 'prevframe':
          obj.prevFrame();
          return undefined;
        case 'attachmovie':
          return obj.attachMovie(args[0], args[1], args[2]);
        case 'swapdepths':
          obj.swapDepths(args[0]);
          return undefined;
        case 'localtoglobal':
          obj.localToGlobal(args[0]);
          return undefined;
        case 'getbytesloaded':
          return 100;
        case 'getbytestotal':
          return 100;
      }
      const fn = obj.props.get(key);
      if (typeof fn === 'function') {
        return fn(obj, args);
      }
      return undefined;
    }

    if (obj instanceof AsSoundObject) {
      if (key === 'attachsound') obj.attachSound(args[0]);
      else if (key === 'start') obj.start(this.num(args[0]), this.num(args[1]));
      else if (key === 'stop') obj.stop();
      else if (key === 'setvolume') obj.setVolume(this.num(args[0]));
      else if (key === 'setpan') obj.setPan(this.num(args[0]));
      return undefined;
    }

    if (obj instanceof AsColorObject) {
      if (key === 'settransform') obj.setTransform(args[0]);
      return undefined;
    }

    if (obj === this.Key && key === 'isdown') {
      return this.Key.isdown(args[0]);
    }

    if (obj === this.Math && typeof (this.Math as any)[key] === 'function') {
      return (this.Math as any)[key](...args);
    }

    const fn = obj[key] ?? obj[propRaw];
    if (typeof fn === 'function') {
      return fn.apply(obj, args);
    }
    return undefined;
  }
}
