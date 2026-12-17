import { resolve } from 'node:path';
import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { loadEnv } from 'vite';
import { defineConfig } from 'vitest/config';

// 仓库根目录的 .env 是平台的配置，端口都在那里统一配
const repoRoot = resolve(import.meta.dirname, '..');

export default defineConfig(({ mode }) => {
  const rootEnv = loadEnv(mode, repoRoot, '');

  // 平台（网关 + 界面）的端口：开发模式下 /api 要代理到这里
  const platformPort = rootEnv.PORT ?? '3001';
  // 前端开发服务器的端口：被占用时 Vite 会自动往后找一个
  const devPort = Number(rootEnv.WEB_DEV_PORT ?? '5173');
  // 也可用环境变量直接覆盖代理目标
  const apiTarget = process.env.VITE_API_TARGET ?? `http://127.0.0.1:${platformPort}`;

  return {
    plugins: [react(), tailwindcss()],
    // 让 Vite 直接读取仓库根目录的 .env，VITE_ 前缀的变量才会进客户端
    envDir: repoRoot,
    server: {
      port: devPort,
      // 端口冲突时自动往后找（5174、5175…），而不是直接启动失败
      strictPort: false,
      proxy: {
        '/api': {
          target: apiTarget,
          changeOrigin: true,
        },
      },
    },
    build: {
      outDir: 'dist',
      target: 'es2022',
      sourcemap: false,
      rollupOptions: {
        output: {
          // 拆出稳定的第三方依赖与图标库：业务代码变更时浏览器缓存仍可复用
          manualChunks(id) {
            if (!id.includes('node_modules')) return undefined;
            if (id.includes('lucide-react')) return 'icons';
            if (id.includes('react-dom') || id.includes('/react/') || id.includes('scheduler')) return 'react-vendor';
            return 'vendor';
          },
        },
      },
    },
    test: {
      environment: 'node',
      include: ['src/**/*.test.ts'],
    },
  };
});
