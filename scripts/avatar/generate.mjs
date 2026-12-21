/**
 * 用 codex CLI 生成大肥鱼的全部姿势立绘，已存在的文件会跳过，失败的下次重跑即可。
 * 用法：node scripts/avatar/generate.mjs [姿势 id ...]
 */
import { existsSync } from 'node:fs';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { generateImage } from './codex-image.mjs';
import { CANVAS_RULES, CHARACTER, POSES, TALK_EDIT_PROMPT, WALK_EDIT_PROMPT } from './poses.mjs';

const ASSET_DIR = fileURLToPath(new URL('../../assets/avatar/', import.meta.url));
const RAW_DIR = join(ASSET_DIR, 'raw');
const LOG_FILE = join(ASSET_DIR, 'generate.log');
const CONCURRENCY = 4;
const USER_REFS = ['ref-fullbody.png', 'ref-chibi-sad.png', 'ref-chibi-whales.png'];

const rawPath = (id, talk = false) => join(RAW_DIR, `${id}${talk ? '-talk' : ''}.png`);

function poseJob(pose) {
  // 以另一帧为底图只改局部（走路的迈步帧）
  if (pose.base) {
    return { out: rawPath(pose.id), refs: [rawPath(pose.base), rawPath('idle')], prompt: WALK_EDIT_PROMPT(pose.prompt.replace(/^WALK_EDIT:/, '')) };
  }
  return {
    out: rawPath(pose.id),
    // idle 是基准图，其他姿势以它为第一参考，保证角色和构图一致
    refs: pose.id === 'idle' ? USER_REFS : [rawPath('idle'), ...USER_REFS],
    prompt: `画面要求：\n- 角色：${CHARACTER}\n- 姿势：${pose.prompt}\n${CANVAS_RULES}`,
  };
}

function talkJob(pose) {
  return { out: rawPath(pose.id, true), refs: [rawPath(pose.id)], prompt: TALK_EDIT_PROMPT };
}

async function runPool(jobs) {
  const queue = jobs.filter((job) => !existsSync(job.out));
  const failed = [];
  const worker = async () => {
    for (let job = queue.shift(); job; job = queue.shift()) {
      const startedAt = Date.now();
      try {
        await generateImage({ cwd: ASSET_DIR, logFile: LOG_FILE, ...job });
        console.log(`✓ ${job.out}（${Math.round((Date.now() - startedAt) / 1000)}s）`);
      } catch (err) {
        failed.push(job.out);
        console.error(`✗ ${err.message}`);
      }
    }
  };
  await Promise.all(Array.from({ length: CONCURRENCY }, worker));
  return failed;
}

async function main() {
  await mkdir(RAW_DIR, { recursive: true });
  const only = new Set(process.argv.slice(2));
  const poses = POSES.filter((p) => !only.size || only.has(p.id));

  const idle = poses.find((p) => p.id === 'idle');
  if (idle) await runPool([poseJob(idle)]);
  if (!existsSync(rawPath('idle'))) throw new Error('基准图 idle 生成失败，无法继续');

  const failed = [
    ...(await runPool(poses.filter((p) => p.id !== 'idle' && !p.base).map(poseJob))),
    // 依赖底图的帧最后画，底图缺了就跳过
    ...(await runPool(poses.filter((p) => p.base && existsSync(rawPath(p.base))).map(poseJob))),
    ...(await runPool(poses.filter((p) => p.talk && existsSync(rawPath(p.id))).map(talkJob))),
  ];
  if (failed.length) {
    console.error(`有 ${failed.length} 张失败，重新运行即可补齐`);
    process.exitCode = 1;
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
