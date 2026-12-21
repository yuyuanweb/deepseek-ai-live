import react from '@vitejs/plugin-react';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';

const API_TARGET = 'http://127.0.0.1:8787';
const ROOT = fileURLToPath(new URL('..', import.meta.url)).replace(/\/$/, '');

export default defineConfig({
  plugins: [react()],
  server: {
    port: 5173,
    // 只在本机回环地址监听，局域网里的其他设备连不上
    host: 'localhost',
    // vite 会把工作区里的文件原样返回（/@fs/...）。直播画面也在本机，必须把敏感目录全部挡掉，
    // 防止有内容把本机文件带上直播：密钥、日志、观众数据、服务端代码、素材原件
    fs: {
      strict: true,
      deny: [
        '.env',
        '.env.*',
        '*.{crt,pem,key,p12}',
        '**/.git/**',
        `${ROOT}/data/**`,
        `${ROOT}/server/**`,
        `${ROOT}/assets/**`,
        `${ROOT}/backup/**`,
        `${ROOT}/scripts/**`,
      ],
    },
    headers: { 'Permissions-Policy': 'microphone=()' },
    proxy: {
      '/api': API_TARGET,
      '/ws': { target: API_TARGET, ws: true, timeout: 0 },
    },
  },
});
