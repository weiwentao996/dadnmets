import { MovieClip } from '../swf/MovieClip';
import type { SwfRuntime } from '../swf/SwfRuntime';
import type { Bounds } from '../swf/SwfTypes';

const FIRE_INTERVAL_TICKS = 1;
const BULLET_SPEED = 18;
const BULLET_LIFE = 55;
const BULLET_DAMAGE = 2;
const HEAVY_BULLET_DAMAGE = 6;
const MAX_BULLETS = 180;
const MAX_PARTICLES = 220;
const OBJECT_HIT_COOLDOWN_TICKS = 8;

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

interface WeaponPose {
  x: number;
  y: number;
  facing: 1 | -1;
  rotation: number;
  scale: number;
}

/**
 * A TypeScript gameplay overlay that gives the original SWF character a
 * gatling gun without modifying the generated ActionScript.
 */
export class GatlingWeapon {
  private equipped = false;
  private fireTimer = 0;
  private sweepClock = 0;
  private barrelSpin = 0;
  private gunTilt = 0;
  private recoil = 0;
  private muzzleFlash = 0;
  private screenShake = 0;
  private notice = '';
  private noticeTimer = 0;
  private shotCount = 0;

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
    this.screenShake = 0;
    this.notice = this.equipped ? '加特林已装备 · 按住空格扫射' : '已收起加特林';
    this.noticeTimer = 90;
    return this.equipped;
  }

  public reset(): void {
    this.equipped = false;
    this.fireTimer = 0;
    this.sweepClock = 0;
    this.barrelSpin = 0;
    this.gunTilt = 0;
    this.recoil = 0;
    this.muzzleFlash = 0;
    this.screenShake = 0;
    this.notice = '';
    this.noticeTimer = 0;
    this.shotCount = 0;
    this.bullets.length = 0;
    this.particles.length = 0;
    this.objectHitCooldowns.clear();
    this.destroyedObjects.clear();
  }

  public update(fireHeld: boolean): void {
    this.noticeTimer = Math.max(0, this.noticeTimer - 1);
    this.muzzleFlash = Math.max(0, this.muzzleFlash - 1);
    this.recoil *= 0.68;
    this.screenShake *= 0.72;
    this.barrelSpin += this.fireTimer > 0 ? 1.65 : 0.12;

    this.updateProjectiles();
    for (const [name, ticks] of this.objectHitCooldowns) {
      if (ticks <= 1) {
        this.objectHitCooldowns.delete(name);
      } else {
        this.objectHitCooldowns.set(name, ticks - 1);
      }
    }

    const scene = this.resolveScene();
    if (!scene) {
      this.gunTilt *= 0.75;
      return;
    }

    const facing = this.getFacing(scene.player);
    const sweep =
      Math.sin(this.sweepClock * 0.23) * 1.8 +
      Math.sin(this.sweepClock * 0.071) * 0.55;
    this.sweepClock++;

    if (!this.equipped || !fireHeld) {
      this.fireTimer = 0;
      this.gunTilt *= 0.72;
      return;
    }

    this.gunTilt += (sweep * 0.027 - this.gunTilt) * 0.3;
    this.fireTimer--;
    if (this.fireTimer > 0) return;

    this.fireTimer = FIRE_INTERVAL_TICKS;
    this.fire(scene, facing, sweep);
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

    if (this.equipped) {
      this.drawWeapon(ctx, scene.player);
    }
    this.drawProjectiles(ctx);
    ctx.restore();

    this.drawStatus(ctx);
  }

  private resolveScene(): GameScene | null {
    if (!this.rt.root || !this.rt.assets.ready) return null;
    const game = this.rt.root.getChildByName('game');
    if (!game || game.removed) return null;
    const player = game.getChildByName('dude1');
    if (!player || player.removed) return null;
    return { game, player };
  }

  private getFacing(player: MovieClip): 1 | -1 {
    return this.rt.num(this.rt.get(player, '_xscale')) < 0 ? -1 : 1;
  }

  private drawWeapon(
    ctx: CanvasRenderingContext2D,
    player: MovieClip
  ): void {
    const facing = this.getFacing(player);
    const pose: WeaponPose = {
      x: this.rt.num(this.rt.get(player, '_x')),
      y: this.rt.num(this.rt.get(player, '_y')) - 61,
      facing,
      rotation: this.gunTilt,
      scale: 1.08,
    };
    this.drawWeaponHardware(ctx, pose);
    this.drawWeaponForeground(ctx, pose);
  }

  private transformWeapon(
    ctx: CanvasRenderingContext2D,
    pose: WeaponPose
  ): void {
    ctx.translate(pose.x, pose.y);
    ctx.scale(pose.facing * pose.scale, pose.scale);
    ctx.rotate(pose.rotation);
    ctx.translate(-this.recoil * 4, 0);
    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';
  }

  private fire(scene: GameScene, facing: 1 | -1, sweep: number): void {
    if (this.bullets.length >= MAX_BULLETS) this.bullets.shift();

    const heavy = this.shotCount % 6 === 5;
    const playerX = this.rt.num(this.rt.get(scene.player, '_x'));
    const playerY = this.rt.num(this.rt.get(scene.player, '_y'));
    const muzzleX = playerX + facing * 90;
    const muzzleY = playerY - 58;

    this.bullets.push({
      x: muzzleX,
      y: muzzleY,
      previousX: muzzleX,
      previousY: muzzleY,
      vx: facing * (BULLET_SPEED + Math.random() * 4),
      vy: sweep + (Math.random() - 0.5) * (heavy ? 1.1 : 0.7),
      life: BULLET_LIFE,
      damage: heavy ? HEAVY_BULLET_DAMAGE : BULLET_DAMAGE,
      heavy,
    });

    this.recoil = Math.min(2.6, this.recoil + (heavy ? 0.95 : 0.62));
    this.muzzleFlash = heavy ? 4 : 2;
    this.screenShake = Math.min(5.5, this.screenShake + (heavy ? 2.4 : 0.95));
    this.spawnShell(playerX + facing * 13, playerY - 51, facing);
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

    for (let i = this.bullets.length - 1; i >= 0; i--) {
      const bullet = this.bullets[i];
      bullet.previousX = bullet.x;
      bullet.previousY = bullet.y;
      bullet.x += bullet.vx;
      bullet.y += bullet.vy;
      bullet.life--;

      const hit = scene ? this.findHit(scene, bullet) : null;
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
      // The regular hit pose is a stopped frame. A lethal shot must enter the
      // knockdown clip so the body's death frames can set alive=false and
      // report the kill through f_kiddie.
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

    // Match the fist's handling for ordinary props: launch them in the
    // direction the character is facing instead of inventing separate damage.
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

  private drawWeaponHardware(
    ctx: CanvasRenderingContext2D,
    pose: WeaponPose
  ): void {
    ctx.save();
    this.transformWeapon(ctx, pose);

    // Shoulder harness keeps the oversized cannon physically tied to the kid.
    ctx.strokeStyle = '#130d18';
    ctx.lineWidth = 5;
    ctx.beginPath();
    ctx.moveTo(-20, -24);
    ctx.lineTo(-9, 24);
    ctx.stroke();
    ctx.strokeStyle = '#b68a3a';
    ctx.lineWidth = 2.2;
    ctx.beginPath();
    ctx.moveTo(-20, -24);
    ctx.lineTo(-9, 24);
    ctx.stroke();

    // Arms wrap around the receiver so the weapon reads as being carried.
    ctx.fillStyle = '#6b3cc2';
    ctx.strokeStyle = '#160d25';
    ctx.lineWidth = 2.4;
    ctx.beginPath();
    ctx.moveTo(-10, 16);
    ctx.quadraticCurveTo(2, 15, 12, 4);
    ctx.lineTo(22, 9);
    ctx.quadraticCurveTo(10, 26, -8, 25);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();

    ctx.beginPath();
    ctx.moveTo(-5, 10);
    ctx.quadraticCurveTo(8, 6, 20, -1);
    ctx.lineTo(25, 5);
    ctx.quadraticCurveTo(10, 15, 0, 18);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();

    // Shoulder stock and receiver.
    ctx.fillStyle = '#343b39';
    ctx.beginPath();
    ctx.moveTo(-25, -13);
    ctx.lineTo(-10, -20);
    ctx.lineTo(25, -18);
    ctx.lineTo(36, -7);
    ctx.lineTo(36, 11);
    ctx.lineTo(22, 21);
    ctx.lineTo(-8, 19);
    ctx.lineTo(-24, 8);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();

    ctx.fillStyle = '#59645e';
    ctx.beginPath();
    ctx.moveTo(-12, -12);
    ctx.lineTo(23, -14);
    ctx.lineTo(32, -5);
    ctx.lineTo(30, 9);
    ctx.lineTo(17, 15);
    ctx.lineTo(-7, 12);
    ctx.lineTo(-16, 4);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();

    // Armored crest and glowing furnace vents.
    ctx.fillStyle = '#414947';
    ctx.beginPath();
    ctx.moveTo(-13, -21);
    ctx.lineTo(4, -29);
    ctx.lineTo(10, -21);
    ctx.lineTo(27, -19);
    ctx.lineTo(36, -9);
    ctx.lineTo(23, -10);
    ctx.lineTo(16, -15);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();

    ctx.globalAlpha = 0.55 + Math.sin(this.barrelSpin * 0.7) * 0.2;
    ctx.fillStyle = '#ff5526';
    for (let i = 0; i < 3; i++) {
      ctx.fillRect(1 + i * 7, -8, 4.5, 12);
    }
    ctx.globalAlpha = 1;

    // Oversized drum magazine and exposed brass feed belt.
    ctx.fillStyle = '#303633';
    ctx.beginPath();
    ctx.arc(-3, 22, 16, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
    ctx.fillStyle = '#7f8967';
    ctx.beginPath();
    ctx.arc(-3, 22, 10.5, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
    ctx.fillStyle = '#242a27';
    ctx.beginPath();
    ctx.arc(-3, 22, 4.2, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
    ctx.strokeStyle = '#d9b74c';
    ctx.lineWidth = 3;
    for (let i = 0; i < 6; i++) {
      ctx.beginPath();
      ctx.moveTo(6 + i * 4.2, 18 - i * 2.8);
      ctx.lineTo(9.6 + i * 4.2, 14 - i * 2.8);
      ctx.stroke();
    }

    // Rotating multi-barrel cluster.
    ctx.strokeStyle = '#130f16';
    ctx.lineWidth = 2.5;
    ctx.fillStyle = '#1b201f';
    ctx.beginPath();
    ctx.arc(34, 0, 16, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
    ctx.fillStyle = '#727c76';
    ctx.beginPath();
    ctx.arc(34, 0, 11.5, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();

    ctx.strokeStyle = '#130f16';
    ctx.lineWidth = 2.2;
    ctx.fillStyle = '#68736d';
    for (let i = -2; i <= 2; i++) {
      const wave = Math.sin(this.barrelSpin + i * 1.3) * 3.2;
      ctx.fillStyle = i === 0 ? '#9ca7a1' : '#68736d';
      ctx.beginPath();
      ctx.roundRect(33 + i * 0.4, i * 4.1 + wave - 2.2, 55, 4.4, 2);
      ctx.fill();
      ctx.stroke();
    }

    // Angular muzzle collar for the heavy-cannon silhouette.
    ctx.fillStyle = '#272e2c';
    ctx.beginPath();
    ctx.moveTo(78, -18);
    ctx.lineTo(91, -13);
    ctx.lineTo(95, 0);
    ctx.lineTo(91, 13);
    ctx.lineTo(78, 18);
    ctx.lineTo(83, 0);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();

    ctx.fillStyle = '#151918';
    ctx.beginPath();
    ctx.ellipse(93, 0, 5, 11, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
    ctx.fillStyle = this.muzzleFlash > 0 ? '#ffd45b' : '#ff6a25';
    ctx.beginPath();
    ctx.ellipse(94, 0, 2.4, 6.6, 0, 0, Math.PI * 2);
    ctx.fill();

    ctx.restore();
  }

  private drawWeaponForeground(
    ctx: CanvasRenderingContext2D,
    pose: WeaponPose
  ): void {
    const flashStrength = Math.min(1, this.muzzleFlash / 4);
    ctx.save();
    this.transformWeapon(ctx, pose);

    // Front grip and both forearms connect the weapon back into the torso.
    ctx.fillStyle = '#4d5752';
    ctx.beginPath();
    ctx.roundRect(30, 11, 7, 18, 3);
    ctx.fill();
    ctx.stroke();

    ctx.fillStyle = '#6b3cc2';
    ctx.strokeStyle = '#160d25';
    ctx.lineWidth = 2.4;
    ctx.beginPath();
    ctx.moveTo(-5, 24);
    ctx.quadraticCurveTo(1, 16, 12, 5);
    ctx.lineTo(20, 10);
    ctx.quadraticCurveTo(8, 20, 5, 29);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();

    ctx.beginPath();
    ctx.moveTo(8, 19);
    ctx.quadraticCurveTo(23, 8, 40, 14);
    ctx.lineTo(36, 23);
    ctx.quadraticCurveTo(22, 19, 14, 25);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();

    // Pale hands overlap the receiver and front grip.
    ctx.fillStyle = '#f1edf7';
    ctx.strokeStyle = '#241c2f';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.ellipse(34, 15, 5.4, 4.6, -0.25, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
    ctx.beginPath();
    ctx.ellipse(10, 8, 5, 4.1, 0.2, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();

    if (flashStrength > 0) {
      ctx.save();
      ctx.translate(96, 0);
      ctx.globalAlpha = flashStrength;
      const glow = ctx.createRadialGradient(0, 0, 1, 0, 0, 40);
      glow.addColorStop(0, '#ffffff');
      glow.addColorStop(0.18, '#fff59d');
      glow.addColorStop(0.5, '#ffad20');
      glow.addColorStop(1, 'rgba(255, 75, 0, 0)');
      ctx.fillStyle = glow;
      ctx.beginPath();
      ctx.arc(0, 0, 40, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = '#fff7b2';
      ctx.beginPath();
      ctx.moveTo(0, -14);
      ctx.lineTo(32, 0);
      ctx.lineTo(0, 14);
      ctx.lineTo(8, 0);
      ctx.closePath();
      ctx.fill();
      ctx.fillStyle = '#ff9d22';
      ctx.beginPath();
      ctx.moveTo(4, -7);
      ctx.lineTo(23, 0);
      ctx.lineTo(4, 7);
      ctx.closePath();
      ctx.fill();
      ctx.restore();
    }

    ctx.restore();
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
