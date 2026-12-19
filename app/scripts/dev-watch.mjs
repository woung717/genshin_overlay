// npm run dev:watch: 소스 변경을 감시해 자동으로 빌드하고 앱에 반영한다.
// - 렌더러(src·public·index.html) 변경: dist/renderer만 다시 빌드 → 실행 중인 Electron 창을 새로고침
// - 메인(electron·hoyolab-page) 변경: Electron 종료 → 메인·렌더러 빌드 → Electron 재시작
// 앱을 직접 종료하면 감시도 함께 끝난다.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import electronPath from 'electron';

const appRoot = path.resolve(import.meta.dirname, '..');
const extraArgs = process.argv.slice(2);

// 최초 실행 준비(venv·game-data·네이티브 확인)와 전체 빌드는 prepare-start에 맡긴다.
await import('./prepare-start.mjs');

const npmCli = process.env.npm_execpath;

function runNpm(args) {
  return new Promise((resolve) => {
    const child = npmCli
      ? spawn(process.execPath, [npmCli, 'run', ...args], { cwd: appRoot, stdio: 'inherit' })
      : spawn(process.platform === 'win32' ? 'npm.cmd' : 'npm', ['run', ...args], { cwd: appRoot, stdio: 'inherit' });
    child.once('error', (error) => {
      console.error(`npm run ${args.join(' ')} 실행 실패:`, error);
      resolve(false);
    });
    child.once('exit', (code) => resolve(code === 0));
  });
}

let electronChild = null;
let shuttingDown = false;

function startElectron() {
  if (shuttingDown) return;
  const child = spawn(electronPath, ['.', ...extraArgs], {
    cwd: appRoot,
    stdio: 'inherit',
    env: { ...process.env, GENSHIN_DEV_WATCH: '1' },
  });
  electronChild = child;
  child.once('exit', (code) => {
    if (electronChild !== child) return;
    electronChild = null;
    void shutdown(code ?? 0);
  });
}

function stopElectron() {
  return new Promise((resolve) => {
    const child = electronChild;
    electronChild = null;
    if (!child || child.exitCode !== null) {
      resolve();
      return;
    }
    const force = setTimeout(() => {
      try { child.kill('SIGKILL'); } catch { /* already gone */ }
    }, 4000);
    child.once('exit', () => {
      clearTimeout(force);
      resolve();
    });
    try { child.kill(); } catch { clearTimeout(force); resolve(); }
  });
}

const watchers = [];

async function shutdown(exitCode) {
  if (shuttingDown) return;
  shuttingDown = true;
  for (const watcher of watchers) watcher.close();
  await stopElectron();
  process.exit(exitCode);
}

const IGNORED = /(?:^|[\\/])(?:\.[^\\/]+|[^\\/]+~)$|\.swp$/;

let rendererTimer = null;
let mainTimer = null;
let pendingRenderer = false;
let pendingMain = false;
let building = false;

function scheduleRenderer() {
  clearTimeout(rendererTimer);
  rendererTimer = setTimeout(() => {
    pendingRenderer = true;
    void drain();
  }, 120);
}

function scheduleMain() {
  clearTimeout(mainTimer);
  mainTimer = setTimeout(() => {
    pendingMain = true;
    void drain();
  }, 160);
}

async function drain() {
  if (building || shuttingDown) return;
  building = true;
  try {
    while (!shuttingDown && (pendingMain || pendingRenderer)) {
      if (pendingMain) {
        pendingMain = false;
        pendingRenderer = false;
        console.log('\n[dev:watch] 메인 변경 감지 — 다시 빌드하고 앱을 재시작합니다…');
        await stopElectron();
        const mainOk = await runNpm(['build:main']);
        const rendererOk = await runNpm(['build:renderer']);
        if (mainOk && rendererOk) startElectron();
        else console.error('[dev:watch] 빌드 실패 — 파일을 저장하면 다시 시도합니다.');
      } else if (pendingRenderer) {
        pendingRenderer = false;
        console.log('\n[dev:watch] 렌더러 변경 감지 — 화면을 다시 빌드합니다…');
        const ok = await runNpm(['build:renderer']);
        if (ok) console.log('[dev:watch] 렌더러 빌드 완료 — 열려 있는 창을 새로고침합니다.');
        else console.error('[dev:watch] 렌더러 빌드 실패 — 파일을 저장하면 다시 시도합니다.');
      }
    }
  } finally {
    building = false;
    if (!shuttingDown && (pendingMain || pendingRenderer)) void drain();
  }
}

function watchDirectory(target, onChanged) {
  if (!fs.existsSync(target)) return;
  try {
    const watcher = fs.watch(target, { recursive: true }, (_event, filename) => {
      if (filename && IGNORED.test(String(filename))) return;
      onChanged();
    });
    watcher.on('error', (error) => console.error(`[dev:watch] 감시 오류 (${target}):`, error));
    watchers.push(watcher);
  } catch (error) {
    console.error(`[dev:watch] 감시 시작 실패 (${target}):`, error);
  }
}

watchDirectory(path.join(appRoot, 'src'), scheduleRenderer);
watchDirectory(path.join(appRoot, 'public'), scheduleRenderer);
watchDirectory(path.join(appRoot, 'electron'), scheduleMain);
watchDirectory(path.join(appRoot, 'hoyolab-page'), scheduleMain);

try {
  const rootWatcher = fs.watch(appRoot, (_event, filename) => {
    const name = String(filename ?? '');
    if (name === 'index.html' || name === 'vite.config.ts') scheduleRenderer();
  });
  rootWatcher.on('error', (error) => console.error('[dev:watch] 루트 감시 오류:', error));
  watchers.push(rootWatcher);
} catch (error) {
  console.error('[dev:watch] 루트 감시 시작 실패:', error);
}

process.on('SIGINT', () => void shutdown(0));
process.on('SIGTERM', () => void shutdown(0));

console.log('\n[dev:watch] 감시 중… (Ctrl+C 또는 앱 종료로 끝냅니다)');
startElectron();
