// Development-only compilation. Packaged builds include these executables.
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { existsSync, statSync } from 'node:fs';
const nativeDir = path.resolve(import.meta.dirname, '../native');
if (process.platform === 'darwin') {
  for (const [source, binary, flags] of [
    ['modifiers.swift', 'modifiers-macos', []],
    ['capture-macos.swift', 'capture-macos', ['-parse-as-library']],
  ]) {
    const src = path.join(nativeDir, source), out = path.join(nativeDir, binary);
    if (existsSync(out) && statSync(out).mtimeMs >= statSync(src).mtimeMs) continue;
    execFileSync('swiftc', ['-O', ...flags, src, '-o', out], { stdio: 'inherit' });
  }
  // N-API stays ABI-compatible with Electron; no node-gyp rebuild is required.
  const source=path.join(nativeDir,'overlay-activation.mm');
  const binary=path.join(nativeDir,'overlay-activation.node');
  if(!existsSync(binary) || statSync(binary).mtimeMs<statSync(source).mtimeMs){
    const headers=[path.resolve(process.execPath,'../../include/node'),'/opt/homebrew/include/node','/usr/local/include/node','/usr/include/node']
      .find(dir=>existsSync(path.join(dir,'node_api.h')));
    if(!headers)throw new Error('Node.js 개발 헤더(node_api.h)가 없습니다. 헤더를 포함한 Node.js를 설치한 뒤 npm start를 실행하세요.');
    execFileSync('clang++',['-std=c++17','-O2','-fobjc-arc','-dynamiclib','-undefined','dynamic_lookup','-DNAPI_VERSION=8','-I',headers,'-framework','AppKit',source,'-o',binary],{stdio:'inherit'});
  }
}
