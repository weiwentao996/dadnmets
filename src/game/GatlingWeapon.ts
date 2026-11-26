import { MovieClip } from '../swf/MovieClip';
import type { SwfRuntime } from '../swf/SwfRuntime';
import type { Bounds, Matrix2D } from '../swf/SwfTypes';

const FIRE_INTERVAL_TICKS = 1;
const BULLET_SPEED = 18;
const BULLET_LIFE = 55;
const BULLET_DAMAGE = 2;
const HEAVY_BULLET_DAMAGE = 6;
const MAX_BULLETS = 180;
const MAX_PARTICLES = 220;
const OBJECT_HIT_COOLDOWN_TICKS = 8;
const BODY_CHILD_DEPTH = 3 - 16384;
const BARREL_TIP_OFFSET = 74;

type PoseMode = 'held' | 'back' | 'knockdown' | 'hidden';

interface Bullet {
  x: number;
  y: number;
  previousX: number;
  previousY: number;
  vx: number;
  vy: number;
  life: number;
  damage: number;
  heavy: boolean;
}

type ParticleKind = 'spark' | 'smoke' | 'shell' | 'debris';

interface Particle {
  kind: ParticleKind;
  x: number;
  y: number;
  vx: number;
  vy: number;
  life: number;
  maxLife: number;
  size: number;
  rotation: number;
  spin: number;
  color?: string;
}

interface GameScene {
  game: MovieClip;
  player: MovieClip;
}

interface HitTarget {
  kind: 'enemy' | 'object';
  mc: MovieClip;
  distance: number;
}

interface TargetPose {
  mode: PoseMode;
  x: number;
  y: number;
  rotation: number;
  scale: number;
}

/**
 * Flash-styled cel-shaded rotary cannon attached directly to the player's
 * MovieClip render pass for proper depth sorting, clipDepth masking, and
 * frame-synced pose/animation adaptation.
 */
export class GatlingWeapon {
  private equipped = false;
  private fireTimer = 0;
  private sweepClock = 0;
  private idleClock = 0;
  private barrelSpin = 0;
  private barrelHeat = 0;
  private gunTilt = 0;
  private recoil = 0;
  private muzzleFlash = 0;
  private screenShake = 0;
  private notice = '';
  private noticeTimer = 0;
  private shotCount = 0;

  private poseMode: PoseMode = 'held';
  private poseX = 6;
  private poseY = -49;
  private poseRot = 0;
  private poseScale = 0.94;
  private poseInitialized = false;

  private activeGame: MovieClip | null = null;
  private attachedPlayer: MovieClip | null = null;
  private readonly bullets: Bullet[] = [];
  private readonly particles: Particle[] = [];
  private readonly objectHitCooldowns = new Map<string, number>();
  private readonly destroyedObjects = new Set<string>();

  constructor(private readonly rt: SwfRuntime) {}

  public get isEquipped(): boolean {
    return this.equipped;
  }

  public toggle(): boolean {
    this.equipped = !this.equipped;
    this.fireTimer = 0;
    this.bullets.length = 0;
    this.particles.length = 0;
    this.muzzleFlash = 0;
    this.recoil = 0;
    this.barrelHeat = 0;
    this.screenShake = 0;
    this.poseInitialized = false;
    this.notice = this.equipped ? '加特林已装备 · 按住空格扫射' : '已收起加特林';
    this.noticeTimer = 90;
    return this.equipped;
  }

  public reset(): void {
    this.equipped = false;
    this.activeGame = null;
    this.detachPlayerHooks();
    this.notice = '';
    this.noticeTimer = 0;
    this.resetRunState();
  }

  private resetRunState(): void {
    this.fireTimer = 0;
    this.sweepClock = 0;
    this.idleClock = 0;
    this.barrelSpin = 0;
    this.barrelHeat = 0;
    this.gunTilt = 0;
    this.recoil = 0;
    this.muzzleFlash = 0;
    this.screenShake = 0;
    this.shotCount = 0;
    this.poseInitialized = false;
    this.bullets.length = 0;
    this.particles.length = 0;
    this.objectHitCooldowns.clear();
    this.destroyedObjects.clear();
  }

  private detachPlayerHooks(): void {
    if (this.attachedPlayer) {
      this.attachedPlayer.onBeforeRender = null;
      this.attachedPlayer.onAfterRender = null;
      this.attachedPlayer = null;
    }
  }

  private attachPlayerHooks(player: MovieClip): void {
    if (this.attachedPlayer === player) return;
    this.detachPlayerHooks();
    this.attachedPlayer = player;
    player.onBeforeRender = (ctx, world, scale, alpha) => {
      if (!this.equipped) return;
      if (this.poseMode === 'back' || this.poseMode === 'knockdown') {
        this.renderAttachedWeapon(ctx, world, scale, alpha, false);
      }
    };
    player.onAfterRender = (ctx, world, scale, alpha) => {
      if (!this.equipped) return;
      if (this.poseMode === 'held') {
        this.renderAttachedWeapon(ctx, world, scale, alpha, true);
      }
    };
  }

  public update(fireHeld: boolean): void {
    const scene = this.resolveScene();
    if (!scene) {
      if (this.activeGame !== null) {
        this.activeGame = null;
        this.detachPlayerHooks();
        this.resetRunState();
      }
      this.noticeTimer = Math.max(0, this.noticeTimer - 1);
      this.gunTilt *= 0.75;
      return;
    }

    if (scene.game !== this.activeGame) {
      this.activeGame = scene.game;
      this.resetRunState();
    }
    this.attachPlayerHooks(scene.player);

    this.idleClock++;
    this.noticeTimer = Math.max(0, this.noticeTimer - 1);
    this.muzzleFlash = Math.max(0, this.muzzleFlash - 1);
    this.recoil *= 0.68;
    this.screenShake *= 0.72;
    this.barrelHeat = Math.max(0, this.barrelHeat - 0.024);
    this.barrelSpin += this.fireTimer > 0 ? 1.55 : 0.06;

    this.updateProjectiles();
    for (const [name, ticks] of this.objectHitCooldowns) {
      if (ticks <= 1) {
        this.objectHitCooldowns.delete(name);
      } else {
        this.objectHitCooldowns.set(name, ticks - 1);
      }
    }

    const scenePaused = this.isScenePaused(scene);
    const canAimAndFire = !scenePaused && this.equipped && fireHeld;
    this.updatePose(scene.player, canAimAndFire);

    if (scenePaused || !this.equipped || !fireHeld || this.poseMode !== 'held') {
      this.fireTimer = 0;
      this.gunTilt *= 0.72;
      return;
    }

    const facing = this.getFacing(scene.player);
    const sweep =
      Math.sin(this.sweepClock * 0.23) * 1.65 +
      Math.sin(this.sweepClock * 0.071) * 0.5;
    this.sweepClock++;

    this.gunTilt += (sweep * 0.025 - this.gunTilt) * 0.3;
    this.fireTimer--;
    if (this.fireTimer > 0) return;

    this.fireTimer = FIRE_INTERVAL_TICKS;
    this.fire(scene, facing, sweep);
  }

  private updatePose(player: MovieClip, firing: boolean): void {
    const target = this.computeTargetPose(player, firing);
    const prevLayer = this.poseMode === 'held' ? 'front' : 'back';
    const nextLayer = target.mode === 'held' ? 'front' : 'back';
    this.poseMode = target.mode;

    if (!this.poseInitialized || prevLayer !== nextLayer) {
      this.poseX = target.x;
      this.poseY = target.y;
      this.poseRot = target.rotation;
      this.poseScale = target.scale;
      this.poseInitialized = true;
      return;
    }

    const blend = 0.45;
    this.poseX += (target.x - this.poseX) * blend;
    this.poseY += (target.y - this.poseY) * blend;
    this.poseRot += (target.rotation - this.poseRot) * blend;
    this.poseScale += (target.scale - this.poseScale) * blend;
  }

  private computeTargetPose(player: MovieClip, firing: boolean): TargetPose {
    const frame = player.currentFrame;
    const bodyChild = player.childrenByDepth.get(BODY_CHILD_DEPTH);
    const bodyFrame = bodyChild && bodyChild.kind === 'mc' ? bodyChild.currentFrame : 1;
    const bodyTotal =
      bodyChild && bodyChild.kind === 'mc' ? Math.max(1, bodyChild.totalFrames) : 1;

    // skeleton (27) and die (38): hide weapon cleanly
    if (frame === 27 || frame === 38) {
      return { mode: 'hidden', x: 0, y: -48, rotation: 0, scale: 0.94 };
    }

    // juggle1 (28), bounce1 (29), bounce2 (30), hitground1 (31): tumbled behind body
    if (frame >= 28 && frame <= 31) {
      const groundDrop = frame === 31 ? -18 : -28;
      return {
        mode: 'knockdown',
        x: -14,
        y: groundDrop,
        rotation: -1.18,
        scale: 0.88,
      };
    }

    // stand (1)
    if (frame === 1) {
      const breath = Math.sin(this.idleClock * 0.14) * 1.2;
      return {
        mode: 'held',
        x: 6,
        y: -49 + breath,
        rotation: 0.015 + this.gunTilt - this.recoil * 0.032,
        scale: 0.94,
      };
    }

    // walk (2): 11-frame cycle, sync double stride bounce & slight pitch
    if (frame === 2) {
      const phase = ((bodyFrame - 1) / bodyTotal) * Math.PI * 2;
      const bounce = -Math.abs(Math.sin(phase)) * 4.4;
      const swayX = Math.cos(phase) * 2.2;
      const strideTilt = Math.sin(phase) * 0.05;
      return {
        mode: 'held',
        x: 7 + swayX,
        y: -48 + bounce,
        rotation: (firing ? 0.01 : 0.045) + strideTilt + this.gunTilt - this.recoil * 0.03,
        scale: 0.94,
      };
    }

    // dash (3): 6-frame cycle, lean forward aggressively
    if (frame === 3) {
      const phase = ((bodyFrame - 1) / bodyTotal) * Math.PI * 2;
      const bounce = -Math.abs(Math.sin(phase)) * 3.4;
      const surgeX = Math.cos(phase) * 2.4;
      return {
        mode: 'held',
        x: 11 + surgeX,
        y: -45 + bounce,
        rotation: (firing ? 0.03 : 0.15) + Math.sin(phase) * 0.045 + this.gunTilt,
        scale: 0.94,
      };
    }

    // Melee attacks, grab/carry/throw, flinch, cutscenes: sling cleanly behind back
    const actionPhase = ((bodyFrame - 1) / bodyTotal) * Math.PI * 2;
    const actionBob = Math.sin(actionPhase) * 2.4;
    const isCarry = frame === 22;
    return {
      mode: 'back',
      x: isCarry ? -18 : -14,
      y: (isCarry ? -52 : -56) + actionBob,
      rotation: isCarry ? -0.92 : -0.76 + Math.sin(actionPhase) * 0.05,
      scale: 0.88,
    };
  }

  public getShakeOffset(): { x: number; y: number } {
    if (this.screenShake < 0.05) return { x: 0, y: 0 };
    return {
      x: (Math.random() - 0.5) * this.screenShake,
      y: (Math.random() - 0.5) * this.screenShake * 0.65,
    };
  }

  public render(ctx: CanvasRenderingContext2D): void {
    const scene = this.resolveScene();
    if (!scene) return;

    const gameMatrix = scene.game.getWorldMatrix();
    ctx.save();
    ctx.transform(
      gameMatrix[0],
      gameMatrix[1],
      gameMatrix[2],
      gameMatrix[3],
      gameMatrix[4],
      gameMatrix[5]
    );
    this.drawProjectiles(ctx);
    ctx.restore();

    this.drawStatus(ctx);
  }

  private renderAttachedWeapon(
    ctx: CanvasRenderingContext2D,
    world: Matrix2D,
    scale: number,
    alpha: number,
    heldInFront: boolean
  ): void {
    ctx.save();
    ctx.setTransform(
      world[0] * scale,
      world[1] * scale,
      world[2] * scale,
      world[3] * scale,
      world[4] * scale,
      world[5] * scale
    );
    ctx.globalAlpha = alpha;
    ctx.translate(this.poseX, this.poseY);
    ctx.rotate(this.poseRot);
    ctx.scale(this.poseScale, this.poseScale);
    if (heldInFront) {
      ctx.translate(-this.recoil * 3.2, 0);
    }
    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';

    this.drawCartoonGatling(ctx, heldInFront);
    ctx.restore();
  }

  private resolveScene(): GameScene | null {
    if (!this.rt.root || !this.rt.assets.ready) return null;
    const game = this.rt.root.getChildByName('game');
    if (!game || game.removed) return null;
    const player = game.getChildByName('dude1');
    if (!player || player.removed) return null;
    return { game, player };
  }

  private isScenePaused(scene: GameScene): boolean {
    return this.rt.bool(this.rt.get(scene.game, 'pause'));
  }

  private isInIntroState(target: MovieClip): boolean {
    const introFrame = target.timeline.labels['intro'];
    return introFrame !== undefined && target.currentFrame === introFrame;
  }

  private getFacing(player: MovieClip): 1 | -1 {
    return this.rt.num(this.rt.get(player, '_xscale')) < 0 ? -1 : 1;
  }

  private fire(scene: GameScene, facing: 1 | -1, sweep: number): void {
    if (this.bullets.length >= MAX_BULLETS) this.bullets.shift();

    const heavy = this.shotCount % 6 === 5;
    const playerX = this.rt.num(this.rt.get(scene.player, '_x'));
    const playerY = this.rt.num(this.rt.get(scene.player, '_y'));
    const reach = (BARREL_TIP_OFFSET - this.recoil * 3.2) * this.poseScale;
    const localMuzzleX = this.poseX + Math.cos(this.poseRot) * reach;
    const localMuzzleY = this.poseY + Math.sin(this.poseRot) * reach;
    const muzzleX = playerX + facing * localMuzzleX;
    const muzzleY = playerY + localMuzzleY;

    this.bullets.push({
      x: muzzleX,
      y: muzzleY,
      previousX: muzzleX,
      previousY: muzzleY,
      vx: facing * (BULLET_SPEED + Math.random() * 4),
      vy: sweep + Math.sin(this.poseRot) * 6 + (Math.random() - 0.5) * (heavy ? 1.0 : 0.65),
      life: BULLET_LIFE,
      damage: heavy ? HEAVY_BULLET_DAMAGE : BULLET_DAMAGE,
      heavy,
    });

    this.recoil = Math.min(2.5, this.recoil + (heavy ? 0.9 : 0.58));
    this.barrelHeat = Math.min(1, this.barrelHeat + 0.08);
    this.muzzleFlash = heavy ? 4 : 2;
    this.screenShake = Math.min(5.0, this.screenShake + (heavy ? 2.1 : 0.85));
    this.spawnShell(playerX + facing * (this.poseX - 4), playerY + this.poseY - 6, facing);
    if (this.shotCount % 2 === 0) {
      this.spawnSmoke(muzzleX, muzzleY, facing);
    }
    if (this.shotCount % 5 === 0) {
      const gunSound = this.rt.get(scene.game, 's_gunshot');
      this.rt.callProp(gunSound, 'start', [0, 0]);
    }
    this.shotCount++;
  }

  private updateProjectiles(): void {
    const scene = this.resolveScene();
    const scenePaused = scene ? this.isScenePaused(scene) : false;

    for (let i = this.bullets.length - 1; i >= 0; i--) {
      const bullet = this.bullets[i];
      bullet.previousX = bullet.x;
      bullet.previousY = bullet.y;
      bullet.x += bullet.vx;
      bullet.y += bullet.vy;
      bullet.life--;

      const hit = scene && !scenePaused ? this.findHit(scene, bullet) : null;
      if (hit) {
        if (hit.kind === 'enemy') {
          this.applyEnemyHit(scene!, hit.mc, bullet);
        } else {
          this.applyPunchableObjectHit(scene!, hit.mc, bullet);
        }
        this.bullets.splice(i, 1);
        continue;
      }

      if (bullet.life <= 0) {
        this.bullets.splice(i, 1);
      }
    }

    for (let i = this.particles.length - 1; i >= 0; i--) {
      const particle = this.particles[i];
      particle.x += particle.vx;
      particle.y += particle.vy;
      particle.rotation += particle.spin;
      particle.life--;
      if (particle.kind === 'shell') {
        particle.vy += 0.34;
        particle.vx *= 0.985;
      } else if (particle.kind === 'debris') {
        particle.vy += 0.24;
        particle.vx *= 0.992;
      } else if (particle.kind === 'spark') {
        particle.vx *= 0.93;
        particle.vy = particle.vy * 0.93 + 0.08;
      } else {
        particle.vx *= 0.96;
        particle.vy -= 0.025;
      }
      if (particle.life <= 0) this.particles.splice(i, 1);
    }
  }

  private findHit(scene: GameScene, bullet: Bullet): HitTarget | null {
    const totalKids = this.rt.num(this.rt.get(scene.game, 'total_kids'));
    let closest: HitTarget | null = null;
    let closestDistance = Number.POSITIVE_INFINITY;
    const pathLeft = Math.min(bullet.previousX, bullet.x) - 8;
    const pathRight = Math.max(bullet.previousX, bullet.x) + 8;

    for (let i = 1; i <= totalKids; i++) {
      const kid = scene.game.getChildByName(`kid${i}`);
      if (!kid || kid.removed) continue;
      if (this.rt.num(this.rt.get(kid, 'health')) <= 0) continue;
      if (this.rt.bool(this.rt.get(kid, 'nohit'))) continue;
      if (this.isInIntroState(kid)) continue;

      const kidX = this.rt.num(this.rt.get(kid, '_x'));
      const kidY = this.rt.num(this.rt.get(kid, '_y'));
      if (kidX < pathLeft || kidX > pathRight) continue;

      // Game-space origins are at the feet; the torso spans roughly 105px above.
      if (bullet.y < kidY - 108 || bullet.y > kidY + 4) continue;

      const distance = Math.abs(kidX - bullet.previousX);
      if (distance < closestDistance) {
        closest = { kind: 'enemy', mc: kid, distance };
        closestDistance = distance;
      }
    }

    const totalObjects = this.rt.num(this.rt.get(scene.game, 'total_objects'));
    for (let i = 1; i <= totalObjects; i++) {
      const object = this.rt.get(scene.game, `object_pt${i}`);
      if (!(object instanceof MovieClip) || object.removed) continue;
      if (!this.rt.bool(this.rt.get(object, 'punch'))) continue;
      if (!this.rt.bool(this.rt.get(object, 'active'))) continue;

      const objectName = object.name.toLowerCase() || `object_pt${i}`;
      if (this.destroyedObjects.has(objectName)) continue;
      if (this.objectHitCooldowns.has(objectName)) continue;

      const bounds = object.getParentSpaceBounds();
      if (!bounds || !this.bulletCrossesBounds(bullet, bounds, pathLeft, pathRight)) {
        continue;
      }

      const distance = this.distanceToBounds(bullet, bounds);
      if (distance < closestDistance) {
        closest = { kind: 'object', mc: object, distance };
        closestDistance = distance;
      }
    }

    return closest;
  }

  private bulletCrossesBounds(
    bullet: Bullet,
    bounds: Bounds,
    pathLeft: number,
    pathRight: number
  ): boolean {
    if (pathRight < bounds.xmin || pathLeft > bounds.xmax) return false;
    return bullet.y >= bounds.ymin - 8 && bullet.y <= bounds.ymax + 8;
  }

  private distanceToBounds(bullet: Bullet, bounds: Bounds): number {
    if (bullet.previousX >= bounds.xmin && bullet.previousX <= bounds.xmax) {
      return Math.abs(bullet.y - (bounds.ymin + bounds.ymax) / 2) * 0.01;
    }
    const edge = bullet.vx > 0 ? bounds.xmin : bounds.xmax;
    return Math.abs(edge - bullet.previousX);
  }

  private applyEnemyHit(scene: GameScene, kid: MovieClip, bullet: Bullet): void {
    this.rt.call(scene.game, 'f_damage', [kid, bullet.damage]);
    const health = this.rt.num(this.rt.get(kid, 'health'));
    if (health <= 0) {
      this.rt.set(kid, 'nohit', true);
      this.rt.callProp(kid, 'gotoandstop', ['hitground1']);
    } else {
      this.rt.callProp(kid, 'gotoandstop', ['hit1']);
      const body = this.rt.get(kid, 'body');
      if (body instanceof MovieClip) {
        this.rt.callProp(body, 'gotoandplay', [1]);
      }
    }

    const impactX = this.rt.num(this.rt.get(kid, '_x'));
    const impactY = bullet.y;
    const direction = bullet.vx >= 0 ? -1 : 1;
    this.spawnImpact(impactX, impactY, direction, bullet.heavy);
  }

  private applyPunchableObjectHit(
    scene: GameScene,
    object: MovieClip,
    bullet: Bullet
  ): void {
    const objectName = object.name.toLowerCase();
    const direction = bullet.vx >= 0 ? 1 : -1;
    this.objectHitCooldowns.set(objectName, OBJECT_HIT_COOLDOWN_TICKS);
    this.screenShake = Math.min(7, this.screenShake + (bullet.heavy ? 2.1 : 0.55));
    this.spawnImpact(bullet.x, bullet.y, direction === 1 ? -1 : 1, bullet.heavy);

    if (this.rt.bool(this.rt.get(object, 'explode'))) {
      this.destroyPunchableObject(scene, object, bullet);
      return;
    }

    const punchFunction = this.rt.get(object, 'punch_function');
    if (typeof punchFunction === 'function' && !this.rt.bool(this.rt.get(object, 'grab'))) {
      this.rt.callProp(object, 'punch_function', [object]);
      return;
    }

    this.rt.call(scene.game, 'f_flipinverse', [object, scene.player]);
    this.rt.set(object, 'speed_toss_y', -6);
    this.rt.set(object, 'speed_toss_x', direction * (10 + Math.random() * 6));
    this.rt.call(scene.game, 'f_calljuggle1', [object]);
  }

  private destroyPunchableObject(
    scene: GameScene,
    object: MovieClip,
    bullet: Bullet
  ): void {
    const objectName = object.name.toLowerCase();
    const bounds = object.getParentSpaceBounds();
    const direction = bullet.vx >= 0 ? -1 : 1;
    this.destroyedObjects.add(objectName);
    this.objectHitCooldowns.delete(objectName);

    const shadow = this.rt.get(object, 'shadow_pt');
    if (shadow instanceof MovieClip) {
      this.rt.call(scene.game, 'f_removechar', [shadow]);
    }

    const explosionSound = this.rt.get(scene.game, 's_explosion6');
    this.rt.callProp(explosionSound, 'start', [0, 0]);
    this.rt.call(scene.game, 'f_explosion', [object]);
    this.rt.set(object, 'active', false);
    this.rt.set(object, 'grab', false);
    this.rt.set(object, 'punch', false);
    this.rt.call(scene.game, 'f_staticrange', []);
    this.rt.callProp(object, 'gotoandstop', ['explode']);

    if (bounds) {
      this.spawnExplosionDebris(
        (bounds.xmin + bounds.xmax) / 2,
        (bounds.ymin + bounds.ymax) / 2,
        direction,
        bullet.heavy ? 16 : 10,
        Math.max(20, bounds.xmax - bounds.xmin)
      );
    }
  }

  private spawnImpact(x: number, y: number, direction: 1 | -1, heavy: boolean): void {
    for (let i = 0; i < (heavy ? 11 : 7); i++) {
      this.spawnParticle({
        kind: 'spark',
        x,
        y,
        vx: direction * (1.2 + Math.random() * 4),
        vy: (Math.random() - 0.5) * 5,
        life: 8 + Math.floor(Math.random() * 8),
        maxLife: 16,
        size: (heavy ? 1.7 : 1.3) + Math.random() * 2,
        rotation: Math.random() * Math.PI,
        spin: (Math.random() - 0.5) * 0.35,
      });
    }
    this.spawnParticle({
      kind: 'smoke',
      x,
      y,
      vx: direction * 0.35,
      vy: -0.45,
      life: 18,
      maxLife: 18,
      size: 5 + Math.random() * 4,
      rotation: 0,
      spin: 0,
    });
  }

  private spawnExplosionDebris(
    centerX: number,
    centerY: number,
    direction: 1 | -1,
    count: number,
    spread: number
  ): void {
    const palette = ['#d9d1c3', '#68675f', '#c68f48', '#7a3b2d', '#f08b2f'];
    for (let i = 0; i < count; i++) {
      const x = centerX + (Math.random() - 0.5) * spread;
      const y = centerY + (Math.random() - 0.5) * spread * 0.8;
      this.spawnParticle({
        kind: 'debris',
        x,
        y,
        vx: direction * (1.2 + Math.random() * 5),
        vy: -2 - Math.random() * 5,
        life: 32 + Math.floor(Math.random() * 35),
        maxLife: 67,
        size: 2 + Math.random() * 5,
        rotation: Math.random() * Math.PI * 2,
        spin: (Math.random() - 0.5) * 0.45,
        color: palette[Math.floor(Math.random() * palette.length)],
      });
    }
  }

  private spawnShell(x: number, y: number, facing: 1 | -1): void {
    this.spawnParticle({
      kind: 'shell',
      x,
      y,
      vx: -facing * (1.5 + Math.random() * 1.8),
      vy: -1.7 - Math.random() * 1.2,
      life: 38 + Math.floor(Math.random() * 12),
      maxLife: 50,
      size: 1.4,
      rotation: Math.random() * Math.PI,
      spin: facing * (0.22 + Math.random() * 0.16),
    });
  }

  private spawnSmoke(x: number, y: number, facing: 1 | -1): void {
    this.spawnParticle({
      kind: 'smoke',
      x: x + facing * 5,
      y,
      vx: facing * (0.45 + Math.random() * 0.55),
      vy: -0.35 - Math.random() * 0.3,
      life: 18 + Math.floor(Math.random() * 10),
      maxLife: 28,
      size: 2.5 + Math.random() * 3,
      rotation: 0,
      spin: 0,
    });
  }

  private spawnParticle(particle: Particle): void {
    if (this.particles.length >= MAX_PARTICLES) this.particles.shift();
    this.particles.push(particle);
  }

  /**
   * Cel-shaded Flash vector style rotary cannon matching the thick black ink
   * outlines, flat 2-tone shading, and chunky proportions of the original SWF art.
   */
  private drawCartoonGatling(
    ctx: CanvasRenderingContext2D,
    heldInFront: boolean
  ): void {
    const ink = '#09080c';

    // Diagonal shoulder sling strap connecting naturally to the torso
    if (heldInFront) {
      ctx.strokeStyle = ink;
      ctx.lineWidth = 6.5;
      ctx.beginPath();
      ctx.moveTo(-18, -26);
      ctx.quadraticCurveTo(-8, -6, 0, 12);
      ctx.stroke();

      ctx.strokeStyle = '#3b255a';
      ctx.lineWidth = 3.2;
      ctx.beginPath();
      ctx.moveTo(-18, -26);
      ctx.quadraticCurveTo(-8, -6, 0, 12);
      ctx.stroke();

      // Strap buckle
      ctx.fillStyle = '#f2b824';
      ctx.strokeStyle = ink;
      ctx.lineWidth = 2.2;
      ctx.beginPath();
      ctx.roundRect(-14, -14, 7, 6, 1.5);
      ctx.fill();
      ctx.stroke();
    }

    // Rear grip / trigger guard
    ctx.fillStyle = '#252333';
    ctx.strokeStyle = ink;
    ctx.lineWidth = 2.8;
    ctx.beginPath();
    ctx.moveTo(-19, 6);
    ctx.lineTo(-24, 19);
    ctx.lineTo(-14, 21);
    ctx.lineTo(-10, 9);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();

    // Top carry handle (chainsaw-style grip bar)
    ctx.strokeStyle = ink;
    ctx.lineWidth = 6.2;
    ctx.beginPath();
    ctx.moveTo(-9, -12);
    ctx.lineTo(-6, -24);
    ctx.lineTo(14, -24);
    ctx.lineTo(17, -11);
    ctx.stroke();

    ctx.strokeStyle = '#4e5266';
    ctx.lineWidth = 2.6;
    ctx.beginPath();
    ctx.moveTo(-9, -12);
    ctx.lineTo(-6, -24);
    ctx.lineTo(14, -24);
    ctx.lineTo(17, -11);
    ctx.stroke();

    // Chunky underslung caution-yellow ammo drum (2-tone cel shaded)
    ctx.fillStyle = '#f2b824';
    ctx.strokeStyle = ink;
    ctx.lineWidth = 2.8;
    ctx.beginPath();
    ctx.arc(1, 16, 13.5, 0, Math.PI * 2);
    ctx.fill();

    // Lower cel shadow crescent on drum
    ctx.save();
    ctx.beginPath();
    ctx.arc(1, 16, 12.2, 0, Math.PI * 2);
    ctx.clip();
    ctx.fillStyle = '#c98810';
    ctx.beginPath();
    ctx.arc(-2, 21, 14, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();

    ctx.strokeStyle = ink;
    ctx.lineWidth = 2.8;
    ctx.beginPath();
    ctx.arc(1, 16, 13.5, 0, Math.PI * 2);
    ctx.stroke();

    // Drum center hub
    ctx.fillStyle = '#2d2b3d';
    ctx.beginPath();
    ctx.arc(1, 16, 5.2, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();

    // Chunky brass ammo belt links feeding upward
    ctx.fillStyle = '#ffcf40';
    ctx.strokeStyle = ink;
    ctx.lineWidth = 2.0;
    for (let i = 0; i < 4; i++) {
      ctx.beginPath();
      ctx.roundRect(10 + i * 2.4, 11 - i * 3.1, 6.2, 3.6, 1.2);
      ctx.fill();
      ctx.stroke();
    }

    // Main chunky receiver housing (cel-shaded dark gunmetal-purple)
    ctx.fillStyle = '#3b3c4f';
    ctx.strokeStyle = ink;
    ctx.lineWidth = 3.0;
    ctx.beginPath();
    ctx.moveTo(-22, -9);
    ctx.lineTo(-14, -14);
    ctx.lineTo(20, -14);
    ctx.lineTo(27, -7);
    ctx.lineTo(27, 9);
    ctx.lineTo(18, 13);
    ctx.lineTo(-15, 13);
    ctx.lineTo(-22, 6);
    ctx.closePath();
    ctx.fill();

    // Crisp top cel highlight & bottom shadow band
    ctx.fillStyle = '#60637d';
    ctx.beginPath();
    ctx.moveTo(-13, -12.5);
    ctx.lineTo(19, -12.5);
    ctx.lineTo(24, -7.5);
    ctx.lineTo(-18, -7.5);
    ctx.closePath();
    ctx.fill();

    ctx.fillStyle = '#242433';
    ctx.beginPath();
    ctx.moveTo(-18, 4);
    ctx.lineTo(25, 4);
    ctx.lineTo(18, 11.5);
    ctx.lineTo(-14, 11.5);
    ctx.closePath();
    ctx.fill();

    // Re-stroke receiver outline cleanly on top of cel bands
    ctx.strokeStyle = ink;
    ctx.lineWidth = 3.0;
    ctx.beginPath();
    ctx.moveTo(-22, -9);
    ctx.lineTo(-14, -14);
    ctx.lineTo(20, -14);
    ctx.lineTo(27, -7);
    ctx.lineTo(27, 9);
    ctx.lineTo(18, 13);
    ctx.lineTo(-15, 13);
    ctx.lineTo(-22, 6);
    ctx.closePath();
    ctx.stroke();

    // Side ejection port & hazard accent stripe
    ctx.fillStyle = '#15141e';
    ctx.beginPath();
    ctx.roundRect(-8, -5, 13, 6.5, 2);
    ctx.fill();
    ctx.strokeStyle = ink;
    ctx.lineWidth = 2.0;
    ctx.stroke();

    // Rotating 4-barrel cartoon cluster (drawn back-to-front by vertical wave)
    const barrels: Array<{ y: number; shade: string }> = [];
    for (let i = 0; i < 4; i++) {
      const angle = this.barrelSpin + (i * Math.PI) / 2;
      const y = Math.sin(angle) * 7.2;
      const frontness = Math.cos(angle);
      const shade =
        frontness > 0.35 ? '#878fa6' : frontness > -0.35 ? '#5c6278' : '#35384a';
      barrels.push({ y, shade });
    }
    barrels.sort((a, b) => a.y - b.y);

    for (const b of barrels) {
      ctx.fillStyle = b.shade;
      ctx.strokeStyle = ink;
      ctx.lineWidth = 2.4;
      ctx.beginPath();
      ctx.roundRect(24, b.y - 2.6, 48, 5.2, 2.2);
      ctx.fill();
      ctx.stroke();

      // Subtle hot barrel tip glow when firing continuously
      if (this.barrelHeat > 0.08) {
        ctx.save();
        ctx.globalAlpha = Math.min(0.75, this.barrelHeat * 0.75);
        ctx.fillStyle = '#ff6a1a';
        ctx.beginPath();
        ctx.roundRect(54, b.y - 1.5, 16, 3.0, 1.2);
        ctx.fill();
        ctx.restore();
      }
    }

    // Mid barrel clamp band
    ctx.fillStyle = '#2d2f40';
    ctx.strokeStyle = ink;
    ctx.lineWidth = 2.6;
    ctx.beginPath();
    ctx.roundRect(41, -11.5, 7.5, 23, 2.5);
    ctx.fill();
    ctx.stroke();

    // Front muzzle collar with caution-yellow stripe
    ctx.fillStyle = '#262838';
    ctx.beginPath();
    ctx.roundRect(62, -12, 10, 24, 3);
    ctx.fill();
    ctx.fillStyle = '#f2b824';
    ctx.fillRect(65, -10.5, 3.8, 21);
    ctx.strokeStyle = ink;
    ctx.lineWidth = 2.8;
    ctx.beginPath();
    ctx.roundRect(62, -12, 10, 24, 3);
    ctx.stroke();

    // Cartoon hands gripping the carry handle & rear grip (held mode only, no extra arms!)
    if (heldInFront) {
      ctx.fillStyle = '#f4f0fa';
      ctx.strokeStyle = ink;
      ctx.lineWidth = 2.6;
      // Front hand on top carry handle
      ctx.beginPath();
      ctx.ellipse(4, -23.5, 6.2, 4.8, 0.08, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();

      // Rear hand on trigger grip
      ctx.beginPath();
      ctx.ellipse(-16, 11, 5.8, 4.8, -0.22, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
    }

    // Comic cel-shaded jagged muzzle flash (matches original Flash FX style)
    if (heldInFront && this.muzzleFlash > 0) {
      const s = 0.75 + (this.muzzleFlash / 4) * 0.45;
      ctx.save();
      ctx.translate(BARREL_TIP_OFFSET, 0);
      ctx.scale(s, s);
      ctx.rotate((this.shotCount % 3 - 1) * 0.14);

      // Outer orange-gold comic burst with thick black ink outline
      ctx.fillStyle = '#ff8c1a';
      ctx.strokeStyle = ink;
      ctx.lineWidth = 2.6;
      ctx.beginPath();
      ctx.moveTo(0, -10);
      ctx.lineTo(13, -15);
      ctx.lineTo(10, -5);
      ctx.lineTo(31, 0);
      ctx.lineTo(10, 5);
      ctx.lineTo(14, 15);
      ctx.lineTo(0, 10);
      ctx.lineTo(4, 0);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();

      // Inner bright yellow-white flash core
      ctx.fillStyle = '#fff6a6';
      ctx.beginPath();
      ctx.moveTo(2, -6);
      ctx.lineTo(20, 0);
      ctx.lineTo(2, 6);
      ctx.lineTo(5, 0);
      ctx.closePath();
      ctx.fill();
      ctx.restore();
    }
  }

  private drawProjectiles(ctx: CanvasRenderingContext2D): void {
    for (const bullet of this.bullets) {
      ctx.save();
      ctx.strokeStyle = bullet.heavy
        ? 'rgba(255, 79, 22, 0.92)'
        : 'rgba(255, 154, 31, 0.68)';
      ctx.lineWidth = bullet.heavy ? 6 : 3.6;
      ctx.beginPath();
      ctx.moveTo(
        bullet.x - bullet.vx * (bullet.heavy ? 2.2 : 1.7),
        bullet.y - bullet.vy * (bullet.heavy ? 2.2 : 1.7)
      );
      ctx.lineTo(bullet.x, bullet.y);
      ctx.stroke();
      ctx.strokeStyle = '#fff3a6';
      ctx.lineWidth = bullet.heavy ? 2.4 : 1.4;
      ctx.beginPath();
      ctx.moveTo(
        bullet.x - bullet.vx * (bullet.heavy ? 1 : 0.75),
        bullet.y - bullet.vy * (bullet.heavy ? 1 : 0.75)
      );
      ctx.lineTo(bullet.x, bullet.y);
      ctx.stroke();
      if (bullet.heavy) {
        ctx.fillStyle = '#fff8ca';
        ctx.beginPath();
        ctx.arc(bullet.x, bullet.y, 3.2, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.restore();
    }

    for (const particle of this.particles) {
      const alpha = Math.max(0, Math.min(1, particle.life / particle.maxLife));
      ctx.save();
      ctx.translate(particle.x, particle.y);
      ctx.rotate(particle.rotation);
      ctx.globalAlpha = alpha;

      if (particle.kind === 'spark') {
        ctx.strokeStyle = particle.life > particle.maxLife / 2 ? '#fff4a3' : '#ff9b2f';
        ctx.lineWidth = particle.size;
        ctx.beginPath();
        ctx.moveTo(-particle.size * 2.5, 0);
        ctx.lineTo(particle.size * 2.5, 0);
        ctx.stroke();
      } else if (particle.kind === 'shell') {
        ctx.fillStyle = '#e8b735';
        ctx.strokeStyle = '#6f4a0b';
        ctx.lineWidth = 0.8;
        ctx.fillRect(-particle.size * 2, -particle.size, particle.size * 4, particle.size * 2);
        ctx.strokeRect(-particle.size * 2, -particle.size, particle.size * 4, particle.size * 2);
      } else if (particle.kind === 'debris') {
        ctx.fillStyle = particle.color ?? '#a7a394';
        ctx.strokeStyle = '#171316';
        ctx.lineWidth = 0.8;
        ctx.fillRect(-particle.size, -particle.size * 0.7, particle.size * 2, particle.size * 1.4);
        ctx.strokeRect(-particle.size, -particle.size * 0.7, particle.size * 2, particle.size * 1.4);
      } else {
        ctx.fillStyle = '#d6d1da';
        ctx.beginPath();
        ctx.arc(0, 0, particle.size * (1.5 - alpha * 0.65), 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.restore();
    }
  }

  private drawStatus(ctx: CanvasRenderingContext2D): void {
    if (!this.equipped && this.noticeTimer <= 0) return;

    ctx.save();
    ctx.textAlign = 'center';

    if (this.noticeTimer > 0) {
      const alpha = Math.min(1, this.noticeTimer / 12);
      ctx.globalAlpha = alpha;
      ctx.font = '900 15px "Microsoft YaHei", sans-serif';
      const width = ctx.measureText(this.notice).width + 30;
      ctx.fillStyle = 'rgba(18, 13, 25, 0.88)';
      ctx.beginPath();
      ctx.roundRect(320 - width / 2, 18, width, 30, 15);
      ctx.fill();
      ctx.strokeStyle = '#ffcc33';
      ctx.lineWidth = 1.5;
      ctx.stroke();
      ctx.fillStyle = '#ffe36e';
      ctx.fillText(this.notice, 320, 39);
    }

    if (this.equipped) {
      ctx.globalAlpha = 0.88;
      ctx.textAlign = 'right';
      ctx.font = '900 11px ui-monospace, monospace';
      ctx.fillStyle = 'rgba(15, 14, 20, 0.78)';
      ctx.fillRect(474, 449, 154, 21);
      ctx.fillStyle = '#facc15';
      ctx.fillText('GATLING · HOLD SPACE', 620, 464);
    }
    ctx.restore();
  }
}
