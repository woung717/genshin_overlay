// Windows 헬퍼를 빌드 시 미리 컴파일한다.
// 런타임에 PowerShell Add-Type으로 C#을 컴파일하면 느린 PC에서
// spawnSync timeout(ETIMEDOUT)이 발생하므로 exe를 패키징한다.
// modifiers-windows.exe는 GetAsyncKeyState 폴링을 PowerShell 없이 수행한다.
import { execFileSync } from 'node:child_process';
import { existsSync, statSync } from 'node:fs';
import path from 'node:path';

const nativeDir = path.resolve(import.meta.dirname, '..', 'native');
const helpers = [
  { source: 'overlay-windows.cs', output: 'overlay-windows.exe' },
  { source: 'modifiers-windows.cs', output: 'modifiers-windows.exe' },
].map(({ source, output }) => ({
  source: path.join(nativeDir, source),
  output: path.join(nativeDir, output),
}));

if (process.platform !== 'win32') {
  console.log('Windows helpers: Windows가 아니므로 건너뜁니다.');
  process.exit(0);
}

const pending = helpers.filter(({ source, output }) =>
  !existsSync(output) || statSync(output).mtimeMs < statSync(source).mtimeMs);
if (pending.length === 0) {
  console.log('Windows helpers: 최신 상태');
  process.exit(0);
}

const windowsDirs = [process.env.WINDIR, process.env.SystemRoot, 'C:\\Windows'].filter(Boolean);
const candidates = [];
for (const dir of new Set(windowsDirs)) {
  candidates.push(path.join(dir, 'Microsoft.NET', 'Framework64', 'v4.0.30319', 'csc.exe'));
  candidates.push(path.join(dir, 'Microsoft.NET', 'Framework', 'v4.0.30319', 'csc.exe'));
}
const csc = candidates.find((candidate) => existsSync(candidate));
if (!csc) {
  console.error('Windows helper 빌드 실패: .NET Framework C# 컴파일러(csc.exe)를 찾지 못했습니다.');
  console.error('Windows 10/11의 .NET Framework 4.x가 설치되어 있어야 합니다.');
  process.exit(1);
}

for (const { source, output } of pending) {
  console.log(`${path.basename(output)} 빌드: ${csc}`);
  execFileSync(csc, ['/nologo', '/optimize+', '/target:exe', '/out:' + output, source], { stdio: 'inherit' });
  console.log(`${path.basename(output)} 생성: ${output}`);
}
