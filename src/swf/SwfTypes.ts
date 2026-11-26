export type Matrix2D = [number, number, number, number, number, number]; // [a, b, c, d, tx, ty]

/** [rm, gm, bm, am, ra, ga, ba, aa] where mult 256 = 1.0, add in -255..255 */
export type CxForm = [number, number, number, number, number, number, number, number];

export interface Bounds {
  xmin: number;
  ymin: number;
  xmax: number;
  ymax: number;
}

export type PlaceOp = [
  'p',
  number, // raw swf depth
  0 | 1, // move flag
  number, // charId (0 if none)
  string, // instance name
  Matrix2D | null,
  CxForm | null,
  number, // raw clipDepth (0 if none)
  Record<string, number[]> | null // clipActions: { load?: number[], enterframe?: number[] }
];

export type RemoveOp = ['r', number];

export type FrameOp = PlaceOp | RemoveOp;

export interface FrameData {
  ops: FrameOp[];
  s: Array<[number, 0 | 1, number]>; // [soundId, stopFlag, loops]
  a: number[]; // scriptIds
}

export interface TimelineData {
  totalFrames: number;
  labels: Record<string, number>;
  frames: FrameData[];
}

export type ButtonRecord = [number, number, Matrix2D, CxForm | null]; // [depth, charId, matrix, cxform]

export interface ButtonData {
  states: {
    up: ButtonRecord[];
    over: ButtonRecord[];
    down: ButtonRecord[];
    hit: ButtonRecord[];
  };
  actions: Record<string, number[]>; // press, rollover, rollout, release
}

export interface EditTextData {
  varName: string;
  fontHeight: number;
  align: number;
  color: string;
  bounds: [number, number, number, number];
}

export interface SwfSceneData {
  stageWidth: number;
  stageHeight: number;
  fps: number;
  bgColor: string;
  exports: Record<string, number>;
  sounds: Record<string, string>;
  /** charId -> [width, height, drawX, drawY] */
  shapes: Record<string, [number, number, number, number]>;
  editTexts: Record<string, EditTextData>;
  buttons: Record<string, ButtonData>;
  sprites: Record<string, TimelineData>;
  root: TimelineData;
}

export const IDENTITY_MATRIX: Matrix2D = [1, 0, 0, 1, 0, 0];
export const IDENTITY_CXFORM: CxForm = [256, 256, 256, 256, 0, 0, 0, 0];

export function multiplyMatrix(m1: Matrix2D, m2: Matrix2D): Matrix2D {
  return [
    m1[0] * m2[0] + m1[2] * m2[1],
    m1[1] * m2[0] + m1[3] * m2[1],
    m1[0] * m2[2] + m1[2] * m2[3],
    m1[1] * m2[2] + m1[3] * m2[3],
    m1[0] * m2[4] + m1[2] * m2[5] + m1[4],
    m1[1] * m2[4] + m1[3] * m2[5] + m1[5],
  ];
}

export function invertMatrix(m: Matrix2D): Matrix2D | null {
  const det = m[0] * m[3] - m[1] * m[2];
  if (Math.abs(det) < 1e-8) return null;
  const invDet = 1 / det;
  const a = m[3] * invDet;
  const b = -m[1] * invDet;
  const c = -m[2] * invDet;
  const d = m[0] * invDet;
  return [
    a,
    b,
    c,
    d,
    -(a * m[4] + c * m[5]),
    -(b * m[4] + d * m[5]),
  ];
}

export function concatCxForm(parent: CxForm, child: CxForm | null): CxForm {
  if (!child) return parent;
  return [
    (parent[0] * child[0]) >> 8,
    (parent[1] * child[1]) >> 8,
    (parent[2] * child[2]) >> 8,
    (parent[3] * child[3]) >> 8,
    Math.max(-255, Math.min(255, ((parent[0] * child[4]) >> 8) + parent[4])),
    Math.max(-255, Math.min(255, ((parent[1] * child[5]) >> 8) + parent[5])),
    Math.max(-255, Math.min(255, ((parent[2] * child[6]) >> 8) + parent[6])),
    Math.max(-255, Math.min(255, ((parent[3] * child[7]) >> 8) + parent[7])),
  ];
}

export function isIdentityRgbCxForm(cx: CxForm): boolean {
  return (
    cx[0] === 256 &&
    cx[1] === 256 &&
    cx[2] === 256 &&
    cx[4] === 0 &&
    cx[5] === 0 &&
    cx[6] === 0
  );
}
