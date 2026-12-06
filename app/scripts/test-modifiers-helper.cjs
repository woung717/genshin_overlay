// Windows 수식 키 모니터(exe)가 실제 OS 키 상태를 읽는지 검증한다.
// PowerShell은 테스트용 키 주입에만 사용하고, 앱 런타임 모니터는 exe를 쓴다.
const { spawn } = require('node:child_process');
const path = require('node:path');
const { createInterface } = require('node:readline');

const exe = path.resolve(__dirname, '..', 'native', 'modifiers-windows.exe');
const states = [];
const waiters = [];

function parse(line) {
  const value = Number(line.trim());
  return Number.isInteger(value) && value >= 0 && value <= 63 ? value : null;
}

function waitFor(predicate, timeoutMs, label) {
  const existing = states.find((value) => predicate(value));
  if (existing !== undefined) return Promise.resolve(existing);
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      const index = waiters.indexOf(entry);
      if (index >= 0) waiters.splice(index, 1);
      reject(new Error(`${label} 대기 시간 초과 (수신 상태: ${JSON.stringify(states)})`));
    }, timeoutMs);
    const entry = {predicate, resolve: (value) => { clearTimeout(timer); resolve(value); }};
    waiters.push(entry);
  });
}

const SEQUENCE = `
Add-Type @'
using System;
using System.Runtime.InteropServices;
public static class GenshinOverlayKeyProbe {
    [DllImport("user32.dll")]
    public static extern void keybd_event(byte bVk, byte bScan, uint dwFlags, UIntPtr dwExtraInfo);
}
'@
[GenshinOverlayKeyProbe]::keybd_event(0x11, 0, 0, [UIntPtr]::Zero)
[GenshinOverlayKeyProbe]::keybd_event(0x10, 0, 0, [UIntPtr]::Zero)
Start-Sleep -Milliseconds 1200
[GenshinOverlayKeyProbe]::keybd_event(0x10, 0, 2, [UIntPtr]::Zero)
[GenshinOverlayKeyProbe]::keybd_event(0x11, 0, 2, [UIntPtr]::Zero)
`;

(async () => {
  if (process.platform !== 'win32') {
    console.log('modifier helper test: Windows가 아니므로 건너뜁니다.');
    return;
  }
  const monitor = spawn(exe, [], { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
  let stderr = '';
  monitor.stderr.on('data', (data) => { stderr = (stderr + String(data)).slice(-2000); });
  const lines = createInterface({ input: monitor.stdout });
  lines.on('line', (line) => {
    const value = parse(line);
    if (value === null) return;
    states.push(value);
    for (const waiter of [...waiters]) {
      if (waiter.predicate(value)) {
        waiters.splice(waiters.indexOf(waiter), 1);
        waiter.resolve(value);
      }
    }
  });

  try {
    await waitFor((value) => value !== undefined, 5000, '초기 heartbeat');
    const keyProcess = spawn('powershell.exe', ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', SEQUENCE], {
      stdio: 'ignore',
      windowsHide: true,
    });
    const chord = await waitFor((value) => (value & 3) === 3, 12000, 'Ctrl+Shift');
    const keyExit = new Promise((resolve) => keyProcess.on('exit', resolve));
    await keyExit;
    const released = await waitFor((value) => (value & 3) === 0 && value >= 0, 5000, '키 해제');
    console.log(`modifier helper test: ${JSON.stringify({ok: true, chord, released, samples: states.length})}`);
  } catch (err) {
    console.error('modifier helper test failed:', err);
    if (stderr) console.error('stderr:', stderr);
    process.exitCode = 1;
  } finally {
    lines.close();
    monitor.kill();
  }
})();
