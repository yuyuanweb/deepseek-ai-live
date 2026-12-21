import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { appendFile } from 'node:fs/promises';
import { relative } from 'node:path';

const TIMEOUT_MS = 6 * 60_000;

/**
 * 让 codex CLI 调用它的图像生成工具，并把结果复制到 out。
 * refs 是参考图，第一张作为构图和画风的基准。
 */
export function generateImage({ cwd, refs, prompt, out, logFile }) {
  const target = relative(cwd, out);
  const instruction = `用图像生成工具画一张图，然后把生成的 PNG 复制到 ${target}，不要做任何别的事。\n\n${prompt}`;
  const args = ['exec', '--skip-git-repo-check', '-s', 'workspace-write', '-C', cwd];
  // 账号可用的模型可能和 codex 全局默认不同，用 CODEX_IMAGE_MODEL 覆盖
  if (process.env.CODEX_IMAGE_MODEL) args.push('-m', process.env.CODEX_IMAGE_MODEL);
  for (const ref of refs) args.push('-i', ref);
  args.push('--', instruction);

  return new Promise((resolve, reject) => {
    const child = spawn('codex', args, { cwd, stdio: ['ignore', 'pipe', 'pipe'] });
    const timer = setTimeout(() => child.kill('SIGTERM'), TIMEOUT_MS);
    const log = (chunk) => void appendFile(logFile, chunk);
    child.stdout.on('data', log);
    child.stderr.on('data', log);
    child.on('close', (code) => {
      clearTimeout(timer);
      if (existsSync(out)) resolve(out);
      else reject(new Error(`codex 退出码 ${code}，没有生成 ${target}，详见 ${logFile}`));
    });
  });
}
