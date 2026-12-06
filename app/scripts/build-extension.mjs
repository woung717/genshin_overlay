// MV3 확장 빌드. esbuild는 Vite의 로컬 의존성을 재사용한다.
// background는 Service Worker(module), content/page는 고전 스크립트로 번들한다.
import { build } from 'esbuild';
import { mkdirSync, rmSync } from 'node:fs';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '..');
const outdir = path.join(root, 'extension', 'dist');
rmSync(outdir, { recursive: true, force: true });
mkdirSync(outdir, { recursive: true });

const common = {
  bundle: true,
  platform: 'browser',
  target: ['chrome116'],
  logLevel: 'warning',
  minify: true,
  legalComments: 'none',
  sourcemap: false,
};
await build({
  ...common,
  entryPoints: [path.join(root, 'extension/src/background.ts')],
  outfile: path.join(outdir, 'background.js'),
  format: 'esm',
});
for (const name of ['content_bridge', 'page_adapter']) {
  await build({
    ...common,
    entryPoints: [path.join(root, 'extension/src', `${name}.ts`)],
    outfile: path.join(outdir, `${name}.js`),
    format: 'iife',
  });
}
console.log(`extension built: ${outdir}`);
