import { readFileSync } from 'node:fs';
import { cp, readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath, URL } from 'node:url';

import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig, type Plugin } from 'vite';

function pdfAssets(): Plugin {
  const main = createRequire(import.meta.url).resolve('pdfjs-dist');
  const buildDir = dirname(main);
  return {
    name: 'pdf-assets',
    apply: 'build',
    async buildStart() {
      // PDF 查看器尚未接入时也发布两个独立文件。接入后 Rollup 复用相同模块和同内容资产。
      this.emitFile({ type: 'chunk', id: main, preserveSignature: 'strict' });
      const name = 'pdf.worker.mjs';
      this.emitFile({ type: 'asset', name, source: await readFile(join(buildDir, name)) });
    },
    async writeBundle({ dir }) {
      if (!dir) return;
      for (const folder of ['cmaps', 'standard_fonts', 'wasm']) {
        await cp(join(buildDir, '..', folder), join(dir, 'assets/pdfjs', folder), { recursive: true });
      }
    },
  };
}

// 开发时前端跑 5173。**开发代理只是兜底**：请求恒为绝对地址直连后端 8000
// （后端已放开 CORS，跨源直连可用），只有当连接配置里的基址指向 Vite 自己
// （`http://127.0.0.1:5173`）时代理才生效——此时代理的目标由 `BACKEND_URL`
// 决定（默认 `http://127.0.0.1:8000`）。换后端的正确做法是在界面里改
// 「连接配置」的后端地址，不是改这个环境变量。
// 生产构建产物由独立静态源提供（后端只提供 /api，不托管前端）。
const backend = process.env.BACKEND_URL ?? 'http://127.0.0.1:8000';
const voiceProxyTarget = process.env.VOICE_PROXY_TARGET ?? 'http://127.0.0.1:8787';

/**
 * 客户端版本号：取 `package.json` 的 `version`（发布时与 tag 同版本统一
 * 更新，这里不另维护一份）。
 */
const packageVersion = ((): string => {
  try {
    const raw = readFileSync(new URL('./package.json', import.meta.url), 'utf8');
    const parsed = JSON.parse(raw) as { version?: unknown };
    return typeof parsed.version === 'string' ? parsed.version.trim() : '';
  } catch {
    return '';
  }
})();

/**
 * 客户端构建短哈希：取环境变量 `SANDBOX_BUILD`（与后端同一个变量名，
 * 打包 / 发布流程注入）；没注入时是开发占位值 `dev`。
 */
const clientBuild = process.env.SANDBOX_BUILD?.trim() || 'dev';

export default defineConfig({
  // 相对路径基址：产物里的资源引用是 `./assets/...` 而不是 `/assets/...`。
  //
  // 两种部署形态都能解析：
  // - web 形态：产物由独立静态源提供（后端只提供 /api），相对引用从 `/` 出发即 `/assets/...`；
  // - 桌面形态：产物由 Tauri 自定义协议提供（Windows 上是 `http://tauri.localhost/`），
  //   同样从根路径解析。
  //
  // 开发模式下 Vite 仍按 `/` 提供服务（`base: './'` 只影响构建产物）。
  base: './',
  plugins: [react(), tailwindcss(), pdfAssets()],
  // 客户端版本号与构建短哈希：构建期注入成字面量（界面展示 + 与服务端的
  // 接口版本兼容判定都读它们）。取不到时给占位值，不让构建失败。
  define: {
    __CONSOLE_VERSION__: JSON.stringify(packageVersion || '0.0.0-dev'),
    __CONSOLE_BUILD__: JSON.stringify(clientBuild),
  },
  resolve: {
    // `@/xxx` 一律指向 src/xxx，与 tsconfig 的 paths 保持一致。
    alias: {
      '@': fileURLToPath(new URL('./src', import.meta.url)),
    },
  },
  server: {
    host: '0.0.0.0',
    port: 5173,
    proxy: {
      // ws: true —— 网页终端的 WebSocket 也走这条代理，不需要额外配置跨域
      '/api': {
        target: backend,
        changeOrigin: true,
        ws: true,
      },
      // 本地语音请求经 Vite 转发到 wrangler dev，保持页面同源并绕过开发态 CORS。
      '/edge': {
        target: voiceProxyTarget,
        changeOrigin: true,
      },
    },
  },
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    sourcemap: false,
    // 文件图标是运行时按需加载的本地 SVG：不内联成 data URI。
    // 内联会把 100+ 个图标全塞进主 chunk（+~400KB），而界面上一次只显示十几个。
    assetsInlineLimit: 0,
    rollupOptions: {
      output: {
        // xterm.js 体积不小，单独切一个 chunk，主包只留页面代码
        manualChunks: {
          xterm: ['@xterm/xterm', '@xterm/addon-fit'],
        },
      },
    },
  },
  worker: {
    /*
     * 语法高亮 Worker 内部按语言**动态 import** grammar（每个 grammar 一个独立
     * chunk），所以产物必须支持代码分割 ⇒ worker 用 ES 模块格式
     * （默认的 iife / UMD 不支持代码分割，Vite 会直接报构建失败）。
     */
    format: 'es',
    rollupOptions: {
      output: {
        /*
         * Shiki core / engine 各自单独成 chunk：**不挂进主包**（主包不需要
         * Shiki——它只在 Worker 里跑）。放在 worker 的 rollupOptions 里，
         * 避免 `build.rollupOptions.output.manualChunks` 把 shiki/core
         * 拉进主图（那会让首页白白预加载一份 Shiki）。
         */
        manualChunks: {
          'shiki-core': ['shiki/core'],
          'shiki-engine': ['shiki/engine/javascript'],
        },
      },
    },
  },
});
