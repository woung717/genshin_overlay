import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// 오버레이 창은 file: 로딩이므로 상대 경로로 번들링한다.
export default defineConfig({
  base: './',
  plugins: [react()],
  build: {
    outDir: 'dist/renderer',
    target: 'chrome130',
    emptyOutDir: true,
    minify: 'esbuild',
    // 릴리스에 원본 소스를 복원할 수 있는 소스맵을 포함하지 않는다.
    sourcemap: false,
  },
  server: {
    port: 5179,
    strictPort: true,
  },
});
