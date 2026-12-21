/**
 * 基于 WebGL 的 2D 网格骨骼形变渲染器。
 * 把单张立绘细分成 16×24 网格，在 GPU 中分区驱动：
 * 脊柱弯曲（脚底钉地）、独立头部歪头/点头/延迟惯性、伪 2.5D 转头、
 * 局部胸口呼吸、头发与裙摆的二次物理飘动与速度拖尾、以及姿势/口型平滑交叉淡化。
 */

export interface MeshUniforms {
  time: number;
  poseScale: number;
  jumpY: number;
  shiftX: number;
  bodyBend: number;
  bodyShiftX: number;
  headTilt: number;
  headNod: number;
  headLagX: number;
  headYaw: number;
  headBounce: number;
  breath: number;
  squashX: number;
  squashY: number;
  flutter: number;
  velX: number;
  flipX: number;
  mouthMix: number;
  crossfade: number;
  /** 迈步相位（弧度），按走过的距离推进 */
  legPhase: number;
  /** 迈步幅度 0..1，站定时为 0 */
  legAmt: number;
}

/** 立绘里腿的位置（纹理坐标，h 从图片底边往上算） */
export interface LegMetrics {
  split: number;
  footH: number;
  apartH: number;
  hipH: number;
}

/**
 * 从立绘的透明通道量出腿的位置：脚底、两腿之间的缝、两腿分开到多高。
 * 每个姿势站法不一样（指向时重心偏一侧），写死的数值会从鞋子中间切开。
 * 量不出分开的两条腿（并腿、坐姿）时返回 null，这个姿势就不做迈腿动画。
 */
export function measureLegs(img: HTMLImageElement): LegMetrics | null {
  const W = img.naturalWidth;
  const H = img.naturalHeight;
  if (!W || !H) return null;
  const canvas = document.createElement('canvas');
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) return null;
  ctx.drawImage(img, 0, 0);
  const { data } = ctx.getImageData(0, 0, W, H);
  const solid = (x: number, y: number) => data[(y * W + x) * 4 + 3]! > 128;
  const x0 = Math.floor(W * 0.36);
  const x1 = Math.ceil(W * 0.64);

  let feet = -1;
  for (let y = H - 1; y >= 0 && feet < 0; y--) {
    for (let x = x0; x < x1; x++) if (solid(x, y)) { feet = y; break; }
  }
  if (feet < 0) return null;

  // 在脚踝到小腿这段找最「空」的一列，就是两腿之间的缝
  const yTop = Math.max(0, feet - Math.round(H * 0.09));
  const yBot = feet - Math.round(H * 0.012);
  let best = -1;
  let bestCount = Infinity;
  for (let x = x0; x < x1; x++) {
    let count = 0;
    for (let y = yTop; y <= yBot; y++) if (solid(x, y)) count++;
    // 缝两边都得有腿
    let leftLeg = false;
    let rightLeg = false;
    for (let dx = 3; dx < W * 0.08 && !(leftLeg && rightLeg); dx++) {
      if (x - dx >= 0 && solid(x - dx, yBot)) leftLeg = true;
      if (x + dx < W && solid(x + dx, yBot)) rightLeg = true;
    }
    if (leftLeg && rightLeg && count < bestCount) {
      bestCount = count;
      best = x;
    }
  }
  if (best < 0 || bestCount > (yBot - yTop) * 0.2) return null;

  // 从脚底往上，缝隙被填满的地方就是两腿合拢处
  let apart = yTop;
  for (let y = feet; y >= 0; y--) {
    if (solid(best, y)) {
      apart = y;
      break;
    }
  }
  const toH = (y: number) => 1 - y / H;
  const apartH = toH(apart);
  return { split: (best + 0.5) / W, footH: toH(feet), apartH, hipH: apartH + 0.02 };
}

const COLS = 16;
const ROWS = 24;
/** 640px 立绘放在 840px 画布中，四周留出跳跃、倾斜、飘动余量 */
export const CANVAS_SIZE = 840;
export const SPRITE_BASE = 640;
const SPRITE_FRAC = SPRITE_BASE / CANVAS_SIZE;
/** 脚底位于画布底部上方 40px（正好对齐 .fish 的 bottom: 0） */
const FEET_CLIP_Y = -1 + (2 * 40) / CANVAS_SIZE;

const VERT_SRC = `
attribute vec2 aUv;
varying vec2 vUv;

uniform float uTime;
uniform float uSpriteFrac;
uniform float uFeetY;
uniform float uPoseScale;

uniform float uJumpY;
uniform float uShiftX;
uniform float uBodyBend;
uniform float uBodyShiftX;
uniform float uHeadTilt;
uniform float uHeadNod;
uniform float uHeadLagX;
uniform float uHeadYaw;
uniform float uHeadBounce;
uniform float uBreath;
uniform float uSquashX;
uniform float uSquashY;
uniform float uFlutter;
uniform float uVelX;
uniform float uFlipX;

vec2 rot2(vec2 p, float a) {
  float c = cos(a);
  float s = sin(a);
  return vec2(p.x * c - p.y * s, p.x * s + p.y * c);
}

void main() {
  vUv = aUv;
  float u = aUv.x;
  float v = aUv.y;
  float h = 1.0 - v;       // 0 = 脚底, 1 = 头顶
  float dx = u - 0.5;      // -0.5..0.5

  float px = dx;
  float py = h;

  // 1. 局部胸口呼吸（只膨起胸腔，脚底不动）
  float chestMask = exp(-pow((h - 0.42) / 0.16, 2.0));
  px *= 1.0 + uBreath * 0.45 * chestMask;
  py += uBreath * 0.015 * smoothstep(0.20, 0.58, h);

  // 2. 独立头部/颈部联动（Q 版头部约占上半身 52%）
  float headMask = smoothstep(0.40, 0.58, h);
  if (headMask > 0.001) {
    vec2 neckPivot = vec2(0.0, 0.47);
    vec2 rel = vec2(px, py) - neckPivot;
    rel = rot2(rel, uHeadTilt * headMask);
    px = neckPivot.x + rel.x;
    py = neckPivot.y + rel.y;

    px += uHeadLagX * headMask;
    py += uHeadNod * headMask;

    // 伪 2.5D 转头透视
    px += uHeadYaw * 0.032 * headMask;
    px *= 1.0 - abs(uHeadYaw) * 0.05 * headMask;
    py += uHeadYaw * px * 0.055 * headMask;
  }

  // 3. 头顶与呆毛微弹性
  float topMask = smoothstep(0.80, 0.98, h);
  py += uHeadBounce * topMask;
  px += uHeadLagX * 0.55 * topMask;

  // 4. 头发、裙摆与鲸鱼尾的二次物理飘动 + 移动拖尾
  float edge = smoothstep(0.11, 0.40, abs(dx));
  float hairZone = smoothstep(0.24, 0.40, h) * smoothstep(0.92, 0.72, h);
  float skirtZone = smoothstep(0.05, 0.15, h) * smoothstep(0.44, 0.26, h);

  float w1 = sin(v * 10.5 - uTime * 4.2 + dx * 4.5);
  float w2 = sin(v * 17.0 - uTime * 6.8 - dx * 3.0) * 0.42;
  float wave = (w1 + w2) * uFlutter;

  px += edge * (hairZone * 0.012 + skirtZone * 0.015) * wave;
  py += edge * (hairZone * 0.005 + skirtZone * 0.007) * cos(v * 9.5 - uTime * 4.0) * uFlutter;

  // 水平移动速度拖尾：头发和裙摆向反方向飘起
  px -= uVelX * edge * (hairZone * 0.048 + skirtZone * 0.062);
  px -= uVelX * smoothstep(0.22, 0.95, h) * 0.016;

  // 5. 脊柱渐进弯曲（脚底稳在地面，上半身自然前倾或摇摆）
  float bendAngle = uBodyBend * smoothstep(0.04, 0.95, h);
  vec2 bent = rot2(vec2(px, py), bendAngle);
  px = bent.x + uBodyShiftX * smoothstep(0.06, 0.85, h);
  py = bent.y;

  // 6. 整体挤压拉伸 + 跳跃偏移
  px *= 1.0 + uSquashX;
  py *= 1.0 + uSquashY;
  px += uShiftX;
  py += uJumpY;

  // 7. 平滑转身（带轻微透视感）
  px *= uFlipX;

  float clipX = px * 2.0 * uSpriteFrac * uPoseScale;
  float clipY = uFeetY + py * 2.0 * uSpriteFrac * uPoseScale;
  gl_Position = vec4(clipX, clipY, 0.0, 1.0);
}
`;

const FRAG_SRC = `
precision mediump float;
varying vec2 vUv;

uniform sampler2D uTexCur;
uniform sampler2D uTexCurTalk;
uniform sampler2D uTexPrev;
uniform float uMouthMix;
uniform float uCrossfade;
uniform float uLegPhase;
uniform float uLegAmt;
// 当前立绘的腿部尺寸（加载立绘时自动量出来，见 measureLegs）
uniform float uLegSplit;  // 两腿之间缝隙的中线（纹理 x）
uniform float uLegFootH;  // 脚底高度（纹理 h，0 = 图片底边）
uniform float uLegApartH; // 这个高度以下两条腿是分开的
uniform float uLegHipH;   // 髋部：从这里往下才动

const float LIFT = 0.03;  // 抬脚高度（纹理高度比例）
const float KICK = 0.008; // 抬起的脚往外迈一点

// 迈步：左右脚交替抬起、略微往外迈。两条腿只会往外分开、不会交叠，所以不需要处理遮挡，鞋子不会被切
vec2 legUv(vec2 uv) {
  if (uLegAmt < 0.001) return uv;
  float h = 1.0 - uv.y;
  float k = clamp((uLegHipH - h) / max(uLegHipH - uLegFootH, 0.01), 0.0, 1.0);
  if (k <= 0.0) return uv;
  float s = sin(uLegPhase);
  bool left = uv.x < uLegSplit;
  float lift = (left ? max(0.0, s) : max(0.0, -s)) * uLegAmt;
  float kick = lift * KICK * k * k;
  vec2 src = vec2(uv.x + (left ? kick : -kick), uv.y + lift * LIFT * k);
  // 两腿分开的高度内，每条腿只从自己那半边取像素：抬脚后缝隙变宽，宽出来的地方是透明的
  if (h < uLegApartH && (left ? src.x > uLegSplit : src.x < uLegSplit)) return vec2(-1.0);
  return src;
}

void main() {
  vec2 uv = legUv(vUv);
  vec4 curClosed = texture2D(uTexCur, uv);
  vec4 curOpen = texture2D(uTexCurTalk, uv);
  vec4 cur = mix(curClosed, curOpen, uMouthMix);
  vec4 prev = texture2D(uTexPrev, uv);
  gl_FragColor = mix(prev, cur, uCrossfade);
}
`;

function compileShader(gl: WebGLRenderingContext, type: number, src: string): WebGLShader | null {
  const shader = gl.createShader(type);
  if (!shader) return null;
  gl.shaderSource(shader, src);
  gl.compileShader(shader);
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    gl.deleteShader(shader);
    return null;
  }
  return shader;
}

const UNIFORM_NAMES = [
  'uTime',
  'uSpriteFrac',
  'uFeetY',
  'uPoseScale',
  'uJumpY',
  'uShiftX',
  'uBodyBend',
  'uBodyShiftX',
  'uHeadTilt',
  'uHeadNod',
  'uHeadLagX',
  'uHeadYaw',
  'uHeadBounce',
  'uBreath',
  'uSquashX',
  'uSquashY',
  'uFlutter',
  'uVelX',
  'uFlipX',
  'uTexCur',
  'uTexCurTalk',
  'uTexPrev',
  'uMouthMix',
  'uCrossfade',
  'uLegPhase',
  'uLegAmt',
  'uLegSplit',
  'uLegFootH',
  'uLegApartH',
  'uLegHipH',
] as const;

type UniformName = (typeof UNIFORM_NAMES)[number];
type UniformMap = Record<UniformName, WebGLUniformLocation | null>;

export class AvatarMeshRenderer {
  private readonly gl: WebGLRenderingContext;
  private readonly program: WebGLProgram;
  private readonly indexCount: number;
  private readonly textures = new Map<string, WebGLTexture>();
  /** 每张立绘量出来的腿部位置；没有的就不做迈腿 */
  private readonly legs = new Map<string, LegMetrics>();
  private readonly loading = new Set<string>();
  private readonly emptyTex: WebGLTexture;
  private readonly loc: UniformMap;
  private destroyed = false;

  private constructor(
    gl: WebGLRenderingContext,
    program: WebGLProgram,
    indexCount: number,
    emptyTex: WebGLTexture,
    loc: UniformMap,
  ) {
    this.gl = gl;
    this.program = program;
    this.indexCount = indexCount;
    this.emptyTex = emptyTex;
    this.loc = loc;
  }

  static create(canvas: HTMLCanvasElement): AvatarMeshRenderer | null {
    const gl = canvas.getContext('webgl', { alpha: true, premultipliedAlpha: true, antialias: true });
    if (!gl) return null;

    const vs = compileShader(gl, gl.VERTEX_SHADER, VERT_SRC);
    const fs = compileShader(gl, gl.FRAGMENT_SHADER, FRAG_SRC);
    if (!vs || !fs) return null;

    const program = gl.createProgram();
    if (!program) return null;
    gl.attachShader(program, vs);
    gl.attachShader(program, fs);
    gl.linkProgram(program);
    gl.deleteShader(vs);
    gl.deleteShader(fs);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
      gl.deleteProgram(program);
      return null;
    }

    // 生成 COLS × ROWS 细分网格
    const uvs: number[] = [];
    for (let r = 0; r <= ROWS; r++) {
      for (let c = 0; c <= COLS; c++) {
        uvs.push(c / COLS, r / ROWS);
      }
    }
    const indices: number[] = [];
    const stride = COLS + 1;
    for (let r = 0; r < ROWS; r++) {
      for (let c = 0; c < COLS; c++) {
        const i0 = r * stride + c;
        const i1 = i0 + 1;
        const i2 = i0 + stride;
        const i3 = i2 + 1;
        indices.push(i0, i2, i1, i1, i2, i3);
      }
    }

    const vbo = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, vbo);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(uvs), gl.STATIC_DRAW);

    const aUv = gl.getAttribLocation(program, 'aUv');
    gl.enableVertexAttribArray(aUv);
    gl.vertexAttribPointer(aUv, 2, gl.FLOAT, false, 0, 0);

    const ibo = gl.createBuffer();
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, ibo);
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, new Uint16Array(indices), gl.STATIC_DRAW);

    // 1×1 全透明占位纹理
    const emptyTex = gl.createTexture()!;
    gl.bindTexture(gl.TEXTURE_2D, emptyTex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array([0, 0, 0, 0]));
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);

    const loc = Object.fromEntries(UNIFORM_NAMES.map((n) => [n, gl.getUniformLocation(program, n)])) as UniformMap;

    gl.useProgram(program);
    gl.uniform1f(loc.uSpriteFrac, SPRITE_FRAC);
    gl.uniform1f(loc.uFeetY, FEET_CLIP_Y);
    gl.uniform1i(loc.uTexCur, 0);
    gl.uniform1i(loc.uTexCurTalk, 1);
    gl.uniform1i(loc.uTexPrev, 2);

    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    gl.clearColor(0, 0, 0, 0);

    return new AvatarMeshRenderer(gl, program, indices.length, emptyTex, loc);
  }

  /** 这张图已经加载成纹理（走路帧缺失时退回正面迈腿） */
  isReady(url: string): boolean {
    return this.textures.has(url);
  }

  preload(urls: string[]): void {
    for (const url of urls) this.ensureTexture(url);
  }

  private ensureTexture(url: string): WebGLTexture {
    const existing = this.textures.get(url);
    if (existing) return existing;
    if (!this.loading.has(url)) {
      this.loading.add(url);
      const img = new Image();
      img.decoding = 'async';
      img.onload = () => {
        if (this.destroyed) return;
        try {
          const legs = measureLegs(img);
          if (legs) this.legs.set(url, legs);
        } catch {
          // 量不出来就不迈腿，不影响显示
        }
        const { gl } = this;
        const tex = gl.createTexture();
        if (!tex) return;
        gl.bindTexture(gl.TEXTURE_2D, tex);
        gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, 1);
        gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, 0);
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, img);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
        this.textures.set(url, tex);
      };
      // 加载失败（比如素材刚生成、服务器还没准备好）过一会儿允许重试，而不是永远当它不存在
      img.onerror = () => window.setTimeout(() => this.loading.delete(url), 15_000);
      img.src = url;
    }
    return this.emptyTex;
  }

  resize(cssSize: number): void {
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const px = Math.round(cssSize * dpr);
    const canvas = this.gl.canvas as HTMLCanvasElement;
    if (canvas.width !== px || canvas.height !== px) {
      canvas.width = px;
      canvas.height = px;
      this.gl.viewport(0, 0, px, px);
    }
  }

  render(curUrl: string, curTalkUrl: string, prevUrl: string | null, u: MeshUniforms): void {
    const { gl, loc } = this;
    const tCur = this.ensureTexture(curUrl);
    const tTalk = curTalkUrl === curUrl ? tCur : this.ensureTexture(curTalkUrl);
    const tPrev = prevUrl ? this.ensureTexture(prevUrl) : tCur;

    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.useProgram(this.program);

    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, tCur);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, tTalk);
    gl.activeTexture(gl.TEXTURE2);
    gl.bindTexture(gl.TEXTURE_2D, tPrev);

    gl.uniform1f(loc.uTime, u.time);
    gl.uniform1f(loc.uPoseScale, u.poseScale);
    gl.uniform1f(loc.uJumpY, u.jumpY);
    gl.uniform1f(loc.uShiftX, u.shiftX);
    gl.uniform1f(loc.uBodyBend, u.bodyBend);
    gl.uniform1f(loc.uBodyShiftX, u.bodyShiftX);
    gl.uniform1f(loc.uHeadTilt, u.headTilt);
    gl.uniform1f(loc.uHeadNod, u.headNod);
    gl.uniform1f(loc.uHeadLagX, u.headLagX);
    gl.uniform1f(loc.uHeadYaw, u.headYaw);
    gl.uniform1f(loc.uHeadBounce, u.headBounce);
    gl.uniform1f(loc.uBreath, u.breath);
    gl.uniform1f(loc.uSquashX, u.squashX);
    gl.uniform1f(loc.uSquashY, u.squashY);
    gl.uniform1f(loc.uFlutter, u.flutter);
    gl.uniform1f(loc.uVelX, u.velX);
    gl.uniform1f(loc.uFlipX, u.flipX);
    gl.uniform1f(loc.uMouthMix, u.mouthMix);
    gl.uniform1f(loc.uCrossfade, u.crossfade);
    const legs = this.legs.get(curUrl);
    gl.uniform1f(loc.uLegPhase, u.legPhase);
    gl.uniform1f(loc.uLegAmt, legs ? u.legAmt : 0);
    if (legs) {
      gl.uniform1f(loc.uLegSplit, legs.split);
      gl.uniform1f(loc.uLegFootH, legs.footH);
      gl.uniform1f(loc.uLegApartH, legs.apartH);
      gl.uniform1f(loc.uLegHipH, legs.hipH);
    }

    gl.drawElements(gl.TRIANGLES, this.indexCount, gl.UNSIGNED_SHORT, 0);
  }

  destroy(): void {
    this.destroyed = true;
    const { gl } = this;
    for (const tex of this.textures.values()) gl.deleteTexture(tex);
    this.textures.clear();
    gl.deleteTexture(this.emptyTex);
    gl.deleteProgram(this.program);
  }
}
