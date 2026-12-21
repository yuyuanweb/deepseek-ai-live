/**
 * 把 codex 生成的立绘处理成直播用素材：
 * 1. 张嘴版只取嘴巴附近一小块，羽化贴回闭嘴图，两帧切换时其他地方不会抖
 * 2. 抠掉洋红色背景，还原半透明边缘的原色
 * 3. 缩放后输出 webp 到 web/public/avatar
 * 用法：node scripts/avatar/build.mjs [姿势 id ...]   不带参数处理全部
 */
import { existsSync } from 'node:fs';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';
import { POSES } from './poses.mjs';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const RAW_DIR = join(ROOT, 'assets/avatar/raw');
const DEBUG_DIR = join(ROOT, 'assets/avatar/debug');
const OUT_DIR = join(ROOT, 'web/public/avatar');
const OUT_SIZE = 768;

/** 背景判定：min(r, b) - g 越大越像洋红。低于 LO 完全保留，高于 HI 完全透明 */
const KEY_LO = 70;
const KEY_HI = 170;

const MOUTH_DIFF_THRESHOLD = 80;
const MOUTH_WINDOW = 40;
const PATCH_RX = 58;
const PATCH_RY = 44;
const PATCH_FEATHER = 16;

async function loadRgb(file) {
  const { data, info } = await sharp(file).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  return { data, width: info.width, height: info.height };
}

/**
 * 在脸部范围内找差异最密集的窗口，就是嘴巴。
 * 立绘都是角色居中，水平方向只搜中间一条，避免把改图时变动的手当成嘴
 */
/** 在哪一块找嘴巴（宽高比例）。正面立绘嘴在正中间；侧身走路帧的脸朝右，嘴偏右 */
const FRONT_MOUTH_AREA = { x0: 0.43, x1: 0.57, y0: 0.12, y1: 0.6 };
const SIDE_MOUTH_AREA = { x0: 0.5, x1: 0.8, y0: 0.3, y1: 0.45 };

function findMouth(closed, open, area = FRONT_MOUTH_AREA) {
  const { width, height } = closed;
  const integral = new Float64Array((width + 1) * (height + 1));
  for (let y = 0; y < height; y++) {
    let rowSum = 0;
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 3;
      const diff =
        Math.abs(closed.data[i] - open.data[i]) + Math.abs(closed.data[i + 1] - open.data[i + 1]) + Math.abs(closed.data[i + 2] - open.data[i + 2]);
      rowSum += diff > MOUTH_DIFF_THRESHOLD ? 1 : 0;
      integral[(y + 1) * (width + 1) + x + 1] = integral[y * (width + 1) + x + 1] + rowSum;
    }
  }
  const sum = (x0, y0, x1, y1) =>
    integral[y1 * (width + 1) + x1] - integral[y0 * (width + 1) + x1] - integral[y1 * (width + 1) + x0] + integral[y0 * (width + 1) + x0];

  let best = { score: -1, x: 0, y: 0 };
  for (let y = Math.round(height * area.y0); y < Math.round(height * area.y1) - MOUTH_WINDOW; y += 2) {
    for (let x = Math.round(width * area.x0) - MOUTH_WINDOW / 2; x < Math.round(width * area.x1) - MOUTH_WINDOW / 2; x += 2) {
      const score = sum(x, y, x + MOUTH_WINDOW, y + MOUTH_WINDOW);
      if (score > best.score) best = { score, x: x + MOUTH_WINDOW / 2, y: y + MOUTH_WINDOW / 2 };
    }
  }
  return best;
}

/** 椭圆羽化遮罩，把张嘴图的嘴巴区域混进闭嘴图 */
function patchMouth(closed, open, center) {
  const out = Buffer.from(closed.data);
  const { width } = closed;
  const rx = PATCH_RX + PATCH_FEATHER;
  const ry = PATCH_RY + PATCH_FEATHER;
  for (let y = Math.max(0, center.y - ry); y < Math.min(closed.height, center.y + ry); y++) {
    for (let x = Math.max(0, center.x - rx); x < Math.min(width, center.x + rx); x++) {
      const d = Math.hypot((x - center.x) / PATCH_RX, (y - center.y) / PATCH_RY);
      const edge = (d - 1) * Math.min(PATCH_RX, PATCH_RY);
      const w = edge <= 0 ? 1 : Math.max(0, 1 - edge / PATCH_FEATHER);
      if (w <= 0) continue;
      const i = (y * width + x) * 3;
      for (let c = 0; c < 3; c++) out[i + c] = Math.round(closed.data[i + c] * (1 - w) + open.data[i + c] * w);
    }
  }
  return { ...closed, data: out };
}

/** 四个角取中位数作为实际背景色 */
function sampleBackground({ data, width, height }) {
  const pick = (x, y) => [...data.subarray((y * width + x) * 3, (y * width + x) * 3 + 3)];
  const samples = [pick(4, 4), pick(width - 5, 4), pick(4, height - 5), pick(width - 5, height - 5)];
  return [0, 1, 2].map((c) => samples.map((s) => s[c]).sort((a, b) => a - b)[1]);
}

/** 抠像：按洋红程度算透明度，半透明像素按 px = a·fg + (1-a)·bg 反解出原色 */
function chromaKey(img) {
  const bg = sampleBackground(img);
  const rgba = Buffer.alloc(img.width * img.height * 4);
  for (let p = 0; p < img.width * img.height; p++) {
    const [r, g, b] = img.data.subarray(p * 3, p * 3 + 3);
    const m = Math.min(r, b) - g;
    const alpha = m <= KEY_LO ? 1 : m >= KEY_HI ? 0 : (KEY_HI - m) / (KEY_HI - KEY_LO);
    const o = p * 4;
    if (alpha > 0 && alpha < 1) {
      const a = Math.max(alpha, 0.15);
      rgba[o] = clamp((r - (1 - a) * bg[0]) / a);
      rgba[o + 1] = clamp((g - (1 - a) * bg[1]) / a);
      rgba[o + 2] = clamp((b - (1 - a) * bg[2]) / a);
    } else {
      rgba[o] = r;
      rgba[o + 1] = g;
      rgba[o + 2] = b;
    }
    rgba[o + 3] = Math.round(alpha * 255);
  }
  return rgba;
}

const clamp = (v) => Math.max(0, Math.min(255, Math.round(v)));

async function writeWebp(img, file, align) {
  let pipeline = sharp(chromaKey(img), { raw: { width: img.width, height: img.height, channels: 4 } }).resize(OUT_SIZE, OUT_SIZE);
  if (align) pipeline = sharp(await alignTo(await pipeline.png().toBuffer(), align));
  await pipeline.webp({ quality: 88, alphaQuality: 100 }).toFile(file);
}

/** 不透明像素的包围盒（脚底、头顶、左右） */
async function alphaBox(input) {
  const { data, info } = await sharp(input).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  let top = info.height, bottom = -1, left = info.width, right = -1;
  for (let y = 0; y < info.height; y++) {
    for (let x = 0; x < info.width; x++) {
      if (data[(y * info.width + x) * 4 + 3] > 128) {
        if (y < top) top = y;
        if (y > bottom) bottom = y;
        if (x < left) left = x;
        if (x > right) right = x;
      }
    }
  }
  return { top, bottom, left, right };
}

/**
 * 按给定变换缩放平移到 OUT_SIZE 画布：让走路帧和正面立绘一样高、脚底在同一条线上、水平居中一致，
 * 切换时人不会忽大忽小或上下跳。同一组走路帧共用一个变换（由中间帧算出），帧之间不抖。
 */
async function alignTo(png, { scale, dx, dy }) {
  const size = Math.round(OUT_SIZE * scale);
  const scaled = await sharp(png).resize(size, size).png().toBuffer();
  const left = Math.round(dx);
  const top = Math.round(dy);
  // 先放到足够大的透明画布上再裁回 OUT_SIZE，允许超出边界
  // sharp 同一条流水线里 extract 会先于 composite 执行，所以分两步
  const pad = OUT_SIZE;
  const big = await sharp({ create: { width: OUT_SIZE + pad * 2, height: OUT_SIZE + pad * 2, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } } })
    .composite([{ input: scaled, left: left + pad, top: top + pad }])
    .png()
    .toBuffer();
  return sharp(big).extract({ left: pad, top: pad, width: OUT_SIZE, height: OUT_SIZE }).png().toBuffer();
}

async function walkAlignment(refFile, baseImg) {
  const ref = await alphaBox(refFile);
  const basePng = await sharp(chromaKey(baseImg), { raw: { width: baseImg.width, height: baseImg.height, channels: 4 } }).resize(OUT_SIZE, OUT_SIZE).png().toBuffer();
  const box = await alphaBox(basePng);
  // 侧身时呆毛/尾巴会让包围盒变化，按身高对齐即可
  const scale = (ref.bottom - ref.top) / (box.bottom - box.top);
  const refCx = (ref.left + ref.right) / 2;
  const cx = ((box.left + box.right) / 2) * scale;
  return { scale, dx: refCx - cx, dy: ref.bottom - box.bottom * scale };
}

async function writeMouthDebug(closed, talk, center, id) {
  const box = { left: Math.max(0, center.x - 110), top: Math.max(0, center.y - 80), width: 220, height: 160 };
  const crop = (img) => sharp(img.data, { raw: { width: img.width, height: img.height, channels: 3 } }).extract(box).png().toBuffer();
  await sharp({ create: { width: 440, height: 160, channels: 3, background: '#fff' } })
    .composite([
      { input: await crop(closed), left: 0, top: 0 },
      { input: await crop(talk), left: 220, top: 0 },
    ])
    .png()
    .toFile(join(DEBUG_DIR, `${id}-mouth.png`));
}

async function main() {
  await mkdir(OUT_DIR, { recursive: true });
  await mkdir(DEBUG_DIR, { recursive: true });

  const only = new Set(process.argv.slice(2));
  // 走路帧对齐到正面立绘：用中间帧算一次变换，三帧共用
  const walkBase = join(RAW_DIR, 'walk-pass.png');
  const walkAlign = existsSync(walkBase) ? await walkAlignment(join(OUT_DIR, 'idle.webp'), await loadRgb(walkBase)) : null;

  for (const pose of POSES) {
    if (only.size && !only.has(pose.id)) continue;
    const closedFile = join(RAW_DIR, `${pose.id}.png`);
    if (!existsSync(closedFile)) {
      console.warn(`跳过 ${pose.id}：缺少原图`);
      continue;
    }
    const closed = await loadRgb(closedFile);
    await writeWebp(closed, join(OUT_DIR, `${pose.id}.webp`), pose.walk ? walkAlign : null);

    const talkFile = join(RAW_DIR, `${pose.id}-talk.png`);
    if (pose.talk && existsSync(talkFile)) {
      const center = findMouth(closed, await loadRgb(talkFile), pose.walk ? SIDE_MOUTH_AREA : FRONT_MOUTH_AREA);
      const talk = patchMouth(closed, await loadRgb(talkFile), center);
      // 张嘴版和闭嘴版用同一个对齐变换，切口型时人不会动
      await writeWebp(talk, join(OUT_DIR, `${pose.id}-talk.webp`), pose.walk ? walkAlign : null);
      await writeMouthDebug(closed, talk, center, pose.id);
      console.log(`✓ ${pose.id} + 口型（嘴巴位置 ${center.x},${center.y}）`);
    } else {
      console.log(`✓ ${pose.id}`);
    }
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
