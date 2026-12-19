// Electron preload 스크립트를 번들한다.
// 샌드박스 렌더러의 preload는 임의 로컬 모듈(./ipc-profile-scope 등)을 require할 수
// 없으므로, tsc가 남긴 상대 require를 esbuild로 인라인해 자체 완결 CJS로 만든다.
import { build } from 'esbuild';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '..');
const outdir = path.join(root, 'dist', 'main');

const entries = [
  ['electron/preload.ts', 'preload.js'],
  ['electron/hoyolab-map-preload.ts', 'hoyolab-map-preload.js'],
];

for (const [source, output] of entries) {
  const result = await build({
    entryPoints: [path.join(root, source)],
    bundle: true,
    write: false,
    format: 'cjs',
    platform: 'node',
    target: ['node20'],
    external: ['electron'],
    minify: true,
    legalComments: 'none',
    sourcemap: false,
    logLevel: 'warning',
  });
  const { writeFile } = await import('node:fs/promises');
  const outfile = path.join(outdir, output);
  await writeFile(outfile, result.outputFiles[0].text);
  console.log(`preload bundled: ${outfile} (${Buffer.byteLength(result.outputFiles[0].text)} bytes)`);
}
