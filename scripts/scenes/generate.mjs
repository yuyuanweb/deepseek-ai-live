/**
 * 生成直播间背景（写实照片风格），按北京时间时段轮换。
 * 用法：node scripts/scenes/generate.mjs [id ...]   已存在的会跳过，删掉 webp 可重新生成
 */
import { existsSync } from 'node:fs';
import { mkdir, rm } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';
import { generateImage } from '../avatar/codex-image.mjs';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const OUT_DIR = resolve(ROOT, 'web/public/scenes');
const TMP_DIR = resolve(ROOT, 'assets/scenes-raw');
const LOG = resolve(ROOT, 'assets/scenes-raw/generate.log');

const COMMON =
  '写实摄影风格，像用全画幅相机实拍的照片，自然光影、真实材质与轻微景深，16:9 横版构图。画面里不要出现任何人物、动物、文字、Logo 或水印。' +
  '画面右侧三分之一留出干净的地面/空间（之后会站一个角色），左侧中部是一面可以挂小黑板的墙或空位。中国城市普通年轻人的家，干净温馨、接地气，不要豪华样板间。';

const COMMON_OUTDOOR =
  '写实摄影风格，像用全画幅相机实拍的照片，自然光影、真实材质与轻微景深，16:9 横版构图。画面里不要出现任何人物、动物、文字、Logo 或水印（招牌也不要有可读的字）。' +
  '画面右侧三分之一留出干净平整的地面（之后会站一个角色），左侧中部背景相对简洁、不杂乱（之后会叠放一块小黑板）。中国城市里普通人日常会去的地方，真实接地气，不要网红打卡布景。';

export const SCENES = [
  { id: 'morning-study', prompt: '清晨的小书房：阳光从左侧窗户斜照进来，木书桌上有笔记本电脑、马克杯和绿植，墙上有软木板。' },
  { id: 'day-desk', prompt: '白天的出租屋工作角：靠窗的书桌、机械键盘、显示器、书架上放着编程书和小手办，窗外是城市楼房，明亮通透。' },
  { id: 'day-cafe', prompt: '白天安静的街角咖啡馆靠窗位置：木桌、拿铁、笔记本电脑，窗外有梧桐树和街道，暖色调。' },
  { id: 'afternoon-living', prompt: '傍晚前的客厅：金色夕阳从阳台照进来，沙发、地毯、落地灯、书架和几盆植物，温暖慵懒。' },
  { id: 'evening-room', prompt: '入夜的房间：窗外是蓝调时刻的城市灯光，室内开着暖黄台灯，书桌上电脑屏幕微亮，氛围安静。' },
  { id: 'night-bedroom', prompt: '深夜的小卧室：床铺好了被子和抱枕，床头小夜灯发出暖光，窗帘半拉，窗外是夜色和零星灯光，准备睡觉休息的感觉。' },
  { id: 'night-cozy', prompt: '深夜温馨小屋：床边挂着暖色串灯，地上有软垫和一杯热牛奶，书架上放着玩偶，昏暗柔和，让人想睡觉。' },
  { id: 'latenight-moon', prompt: '凌晨的卧室：只有月光从窗户洒进来和一盏很暗的小夜灯，床铺凌乱柔软，非常安静，蓝紫色冷暖对比。' },
  // 室外
  { id: 'morning-park', outdoor: true, prompt: '清晨的小区公园：湖边步道和木长椅，薄雾和斜射的朝阳，柳树和草坪带着露水，清新安静。' },
  { id: 'day-rooftop', outdoor: true, prompt: '白天的楼顶天台：一张小折叠桌上放着笔记本电脑和冰饮，几盆绿植，远处是城市楼群和蓝天白云，阳光明媚。' },
  { id: 'day-campus', outdoor: true, prompt: '白天的大学校园：林荫道边的大草坪，远处是教学楼和图书馆，梧桐树影斑驳，青春轻松。' },
  { id: 'evening-riverside', outdoor: true, prompt: '傍晚的江边步道：天边是橙粉色晚霞，江面倒映着夕阳，远处跨江大桥和城市天际线，栏杆和路灯刚亮起。' },
  { id: 'night-market', outdoor: true, prompt: '夜晚的街边夜市：一排小吃摊冒着热气，暖黄灯泡串和霓虹灯光，地面微湿反光，热闹有烟火气，但画面右侧路面空着。' },
  { id: 'night-camping', outdoor: true, prompt: '深夜的郊外露营地：草地上一顶亮着暖灯的帐篷和折叠椅，旁边小篝火，头顶是满天繁星和银河，远处山的剪影。' },
];

async function main() {
  const only = new Set(process.argv.slice(2));
  await mkdir(OUT_DIR, { recursive: true });
  await mkdir(TMP_DIR, { recursive: true });
  const todo = SCENES.filter((s) => (!only.size || only.has(s.id)) && !existsSync(resolve(OUT_DIR, `${s.id}.webp`)));
  const run = async (scene) => {
    const raw = resolve(TMP_DIR, `${scene.id}.png`);
    try {
      await generateImage({ cwd: ROOT, refs: [], prompt: `${scene.prompt}\n${scene.outdoor ? COMMON_OUTDOOR : COMMON}`, out: raw, logFile: LOG });
      await sharp(raw).resize(1920, 1080, { fit: 'cover' }).webp({ quality: 82 }).toFile(resolve(OUT_DIR, `${scene.id}.webp`));
      await rm(raw, { force: true });
      console.log('ok', scene.id);
    } catch (err) {
      console.error('fail', scene.id, err.message);
    }
  };
  // 两路并发，codex 太多并发容易被限流
  const queue = [...todo];
  await Promise.all([0, 1].map(async () => { while (queue.length) await run(queue.shift()); }));
}

main();
