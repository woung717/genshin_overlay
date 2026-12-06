// Windows portable 런타임 빌드 스크립트.
// Windows embeddable Python을 내려받아 app/runtime/python 에 풀고,
// 엔진 런타임 의존성(requirements-runtime.txt)을 그 안의 site-packages 에 설치한다.
// Windows 전용이다(Python zipfile, python.exe 경로 가정).
import { execFileSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pruneSitePackages } from './prune-runtime.mjs';

const APP_DIR = path.resolve(import.meta.dirname, '..');
const RUNTIME_DIR = path.join(APP_DIR, 'runtime');
const PYTHON_DIR = path.join(RUNTIME_DIR, 'python');
const SITE_PACKAGES_DIR = path.join(PYTHON_DIR, 'Lib', 'site-packages');
const REQUIREMENTS = path.join(APP_DIR, 'engine', 'requirements-runtime.txt');

// 3.12.x embeddable amd64. CI의 setup-python 3.12와 minor 버전이 맞아야 wheel 태그가 호환된다.
const PYTHON_VERSION = process.env.GENSHIN_OVERLAY_PYTHON_VERSION || '3.12.10';
const [PY_MAJOR, PY_MINOR] = PYTHON_VERSION.split('.');
const PTH_NAME = `python${PY_MAJOR}${PY_MINOR}._pth`;

if (process.platform !== 'win32') {
  console.error(
    `build-win-runtime.mjs는 Windows에서만 실행할 수 있습니다. (현재 platform: ${process.platform})`,
  );
  process.exit(1);
}

function dirSize(dir) {
  let total = 0;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    total += entry.isDirectory() ? dirSize(full) : statSync(full).size;
  }
  return total;
}

function removePycacheDirs(dir) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (!entry.isDirectory()) continue;
    if (entry.name === '__pycache__') rmSync(full, { recursive: true, force: true });
    else removePycacheDirs(full);
  }
}

// embeddable Python은 _pth 파일로 sys.path를 구성한다.
// Lib\site-packages 를 추가하고 `import site` 주석을 해제해야 설치한 패키지를 찾는다.
function patchPthFile() {
  const pthPath = path.join(PYTHON_DIR, PTH_NAME);
  if (!existsSync(pthPath)) {
    throw new Error(`_pth 파일을 찾을 수 없습니다: ${pthPath}`);
  }

  const original = readFileSync(pthPath, 'utf8');
  const eol = original.includes('\r\n') ? '\r\n' : '\n';
  const lines = original.split(/\r?\n/);

  const importSiteIndex = lines.findIndex((line) => /^#?\s*import\s+site$/.test(line.trim()));
  if (importSiteIndex !== -1) lines[importSiteIndex] = 'import site';
  else lines.push('import site');

  const hasSitePackages = lines.some(
    (line) => line.trim().toLowerCase() === 'lib\\site-packages',
  );
  if (!hasSitePackages) {
    const insertAt = lines.findIndex((line) => line.trim() === 'import site');
    lines.splice(insertAt, 0, 'Lib\\site-packages');
  }

  writeFileSync(pthPath, lines.join(eol));
  console.log(`patched ${path.relative(APP_DIR, pthPath)}`);
}

async function main() {
  const pythonExe = path.join(PYTHON_DIR, 'python.exe');
  const pthPath = path.join(PYTHON_DIR, PTH_NAME);
  const zipName = `python-${PYTHON_VERSION}-embed-amd64.zip`;
  const zipPath = path.join(os.tmpdir(), zipName);
  const url = `https://www.python.org/ftp/python/${PYTHON_VERSION}/${zipName}`;

  // pip와 압축 해제에 쓸 Python은 PYTHON 환경변수, 저장소 .venv(Windows), 또는 PATH의
  // python을 사용한다. embeddable 런타임과 minor 버전이 다르면 cp312 wheel 대신 cp313
  // 등이 설치되므로 설치 전에 반드시 확인한다.
  const venvPython = path.join(APP_DIR, '..', '.venv', 'Scripts', 'python.exe');
  const pipPython = process.env.PYTHON || (existsSync(venvPython) ? venvPython : 'python');
  const pipVersion = execFileSync(
    pipPython,
    ['-c', 'import sys;print(f"{sys.version_info.major}.{sys.version_info.minor}")'],
    { encoding: 'utf8' },
  ).trim();
  if (pipVersion !== `${PY_MAJOR}.${PY_MINOR}`) {
    throw new Error(
      `pip Python ${pipVersion}은 embeddable ${PY_MAJOR}.${PY_MINOR}과 호환되지 않습니다. ` +
        `PYTHON 환경변수로 ${PY_MAJOR}.${PY_MINOR} 인터프리터를 지정하세요.`,
    );
  }
  console.log(`using Python ${pipVersion}: ${pipPython}`);

  console.log(`downloading ${url}`);
  const res = await fetch(url);
  if (!res.ok) {
    throw new Error(`Python embeddable 다운로드 실패: ${res.status} ${res.statusText} (${url})`);
  }
  writeFileSync(zipPath, Buffer.from(await res.arrayBuffer()));

  try {
    rmSync(RUNTIME_DIR, { recursive: true, force: true });
    mkdirSync(PYTHON_DIR, { recursive: true });

    // Windows 러너의 PowerShell 압축 해제는 .NET 오버로드 변경으로 실패하면서도 종료
    // 코드 0을 반환할 수 있다(빈 디렉터리에 pip만 설치되는 문제). 이미 필수인 Python의
    // zipfile로 압축을 풀어 결과를 결정적으로 만든다.
    console.log(`extracting to ${PYTHON_DIR}`);
    execFileSync(pipPython, ['-m', 'zipfile', '-e', zipPath, PYTHON_DIR], { stdio: 'inherit' });
    if (!existsSync(pythonExe) || !existsSync(pthPath)) {
      throw new Error(
        `embeddable Python 압축 해제 실패: ${PYTHON_DIR} (python.exe 또는 ${PTH_NAME} 없음)`,
      );
    }

    console.log(`installing runtime requirements into ${SITE_PACKAGES_DIR} (pip: ${pipPython})`);
    execFileSync(
      pipPython,
      [
        '-m',
        'pip',
        'install',
        '--disable-pip-version-check',
        '--no-warn-script-location',
        '--no-compile',
        '--upgrade',
        '--target',
        SITE_PACKAGES_DIR,
        '-r',
        REQUIREMENTS,
      ],
      { stdio: 'inherit', env: { ...process.env, PYTHONNOUSERSITE: '1' } },
    );

    patchPthFile();

    console.log('pruning unused runtime files...');
    const beforePrune = dirSize(PYTHON_DIR);
    const pruned = pruneSitePackages(SITE_PACKAGES_DIR);
    rmSync(path.join(PYTHON_DIR, 'pythonw.exe'), { force: true });
    const prunedMb = ((beforePrune - dirSize(PYTHON_DIR)) / (1024 * 1024)).toFixed(1);
    console.log(`pruned ${pruned.removed} entries, ${prunedMb} MB`);

    console.log('verifying bundled runtime...');
    const smoke = execFileSync(
      pythonExe,
      ['-c', "import cv2, numpy, mss, websockets; cv2.SIFT_create(); cv2.GaussianBlur(numpy.zeros((8, 8), dtype=numpy.float32), (3, 3), 0); print('runtime ok', cv2.__version__)"],
      { encoding: 'utf8' },
    ).trim();
    console.log(smoke);

    // .pyc/__pycache__는 zip 크기만 늘리므로 제거한다.
    removePycacheDirs(PYTHON_DIR);

    const pyVersion = execFileSync(pythonExe, ['-V'], { encoding: 'utf8' }).trim();
    const sizeMb = (dirSize(PYTHON_DIR) / (1024 * 1024)).toFixed(1);
    console.log('runtime build complete');
    console.log(`  ${pyVersion}`);
    console.log(`  runtime: ${PYTHON_DIR}`);
    console.log(`  size: ${sizeMb} MB`);
  } finally {
    rmSync(zipPath, { force: true });
  }
}

main().catch((err) => {
  console.error('runtime build failed:', err instanceof Error ? err.message : err);
  process.exitCode = 1;
});
