// tsc가 만든 메인 프로세스 JS를 esbuild로 minify한다.
// 릴리스 산출물에 읽기 쉬운 원본 형태가 남지 않도록 build:main 마지막 단계에서 실행한다.
import { readdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { transform } from 'esbuild';

const outdir = path.resolve(import.meta.dirname, '..', 'dist', 'main');
const files = (await readdir(outdir)).filter((file) => file.endsWith('.js'));

let before = 0;
let after = 0;
for (const file of files) {
  const fullPath = path.join(outdir, file);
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
