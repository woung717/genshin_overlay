// tsc가 만든 메인 프로세스 JS를 esbuild로 minify한다.
// 릴리스 산출물에 읽을 수 있는 원본 형태가 남지 않도록 build:main 마지막 단계에서 실행한다.
import { readdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { transform } from 'esbuild';

const outdir = path.resolve(import.meta.dirname, '..', 'dist', 'main');

async function collectJsFiles(dir) {
  const entries = await readdir(dir, { withFileTypes: true });
  const files = [];
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) files.push(...await collectJsFiles(full));
    else if (entry.name.endsWith('.js')) files.push(full);
  }
  return files;
}

const files = await collectJsFiles(outdir);

let before = 0;
let after = 0;
for (const fullPath of files) {
  const code = await readFile(fullPath, 'utf8');
  const result = await transform(code, {
    loader: 'js',
    minify: true,
    target: 'node20',
    legalComments: 'none',
  });
  await writeFile(fullPath, result.code);
  before += Buffer.byteLength(code);
  after += Buffer.byteLength(result.code);
}

if (files.length === 0) {
  console.error(`main minify 실패: ${outdir}에 JS 파일이 없습니다.`);
  process.exit(1);
}

console.log(`main minified: ${files.length} files, ${before} -> ${after} bytes`);
