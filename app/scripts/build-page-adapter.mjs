// HoYoLAB 관리 창 MAIN world에 주입할 페이지 어댑터를 번들한다.
// 빌드 결과는 dist/main/hoyolab-manager-adapter.js이며 메인 프로세스가 읽어 executeJavaScript로 주입한다.
import { build } from 'esbuild';
import { mkdirSync } from 'node:fs';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '..');
const outdir = path.join(root, 'dist', 'main');
mkdirSync(outdir, { recursive: true });

const result = await build({
  entryPoints: [path.join(root, 'hoyolab-page', 'manager-adapter.ts')],
  bundle: true,
  write: false,
  format: 'iife',
  platform: 'browser',
  target: ['chrome130'],
  minify: true,
  legalComments: 'none',
  sourcemap: false,
  logLevel: 'warning',
});

const outfile = path.join(outdir, 'hoyolab-manager-adapter.js');
const { writeFile } = await import('node:fs/promises');
await writeFile(outfile, result.outputFiles[0].text);
console.log(`page adapter built: ${outfile} (${Buffer.byteLength(result.outputFiles[0].text)} bytes)`);
