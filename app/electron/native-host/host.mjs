#!/usr/bin/env node
// Native Messaging Host (Node, ESM).
// 브라우저(spawn) ↔ 이 스크립트(stdio NMH, 4바이트 LE 길이 프레임) ↔ 데스크톱 앱(루프백 WebSocket).
// - 확장 ID allowlist: Chromium이 마지막 인자로 넣어주는 chrome-extension://<id> 원본을 검증한다.
// - 앱이 재시작되면 ~/.genshin-overlay/native-host-config.json의 포트/token이 바뀐다.
//   따라서 재연결 때마다 설정을 다시 읽는다.
// - 로그인 정보는 다루지 않는다. 토큰 파일(앱이 생성, chmod 600)로만 앱에 접속한다.
import { WebSocket } from 'ws';
import { readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { homedir } from 'node:os';

const CONFIG_FILE = process.env.GENSHIN_OVERLAY_NM_CONFIG || join(homedir(), '.genshin-overlay', 'native-host-config.json');
// Chrome native messaging은 브라우저→호스트 방향 프레임을 최대 4GB까지 허용한다(1MB 제한은
// 반대 방향). 지도 전체 마커 응답이 1MB를 넘어 조용히 폐기되면 앱은 응답 없이 25초를
// 기다리므로, 수집 목록까지 포함해도 남는 4MB로 올린다.
const MAX_RAW = 4 * 1024 * 1024;

const ARGV = process.argv.slice(2);
const originArg = ARGV.filter((a) => a.startsWith('chrome-extension://'))[0] ?? null;
const originExtId = originArg?.replace(/^chrome-extension:\/\//, '').replace(/\/.*$/, '') ?? '';

let config = null;
let socket = null;
const pendingToApp = [];
const MAX_QUEUE = 64;

function readConfig() {
  if (!existsSync(CONFIG_FILE)) throw new Error(`설정 파일 없음: ${CONFIG_FILE}`);
  const parsed = JSON.parse(readFileSync(CONFIG_FILE, 'utf8'));
  if (!parsed?.token || typeof parsed.token !== 'string' || !parsed?.ws_url || typeof parsed.ws_url !== 'string'
    || !Array.isArray(parsed?.allowed_extension_ids) || parsed.allowed_extension_ids.length === 0) {
    throw new Error('설정 불완전(token/ws_url/allowed_extension_ids)');
  }
  if (!originExtId || !parsed.allowed_extension_ids.includes(originExtId)) {
    throw new Error(`허용되지 않은 확장: ${originExtId || '(없음)'}`);
  }
  return parsed;
}

function fail(reason) {
  process.stderr.write(`[nmh] ${reason}\n`);
  process.exit(1);
}

try {
  config = readConfig();
} catch (error) {
  fail(`설정 읽기 실패: ${error?.message ?? error}`);
}

function sendApp(obj) {
  if (socket && socket.readyState === WebSocket.OPEN) {
    socket.send(JSON.stringify(obj));
  } else if (pendingToApp.length < MAX_QUEUE) {
    pendingToApp.push(obj);
  }
}

function sendBrowser(obj) {
  const json = Buffer.from(JSON.stringify(obj), 'utf8');
  const head = Buffer.alloc(4);
  head.writeUInt32LE(json.length, 0);
  process.stdout.write(head);
  process.stdout.write(json);
}

function readStdioFrames() {
  let buf = Buffer.alloc(0);
  process.stdin.on('data', (chunk) => {
    buf = Buffer.concat([buf, chunk]);
    while (buf.length >= 4) {
      const len = buf.readUInt32LE(0);
      if (len > MAX_RAW) {
        process.stderr.write('[nmh] oversized frame dropped\n');
        buf = Buffer.alloc(0);
        return;
      }
      if (buf.length < 4 + len) return;
      const frame = buf.subarray(4, 4 + len);
      buf = buf.subarray(4 + len);
      let parsed = null;
      try {
        parsed = JSON.parse(frame.toString('utf8'));
      } catch {
        process.stderr.write('[nmh] invalid payload dropped\n');
        continue;
      }
      if (parsed && typeof parsed === 'object' && parsed.v === 1) {
        parsed._origin_extension_id = originExtId;
        sendApp(parsed);
      }
    }
  });
}

readStdioFrames();

function connectApp() {
  let next = null;
  try {
    next = readConfig();
    config = next;
  } catch (error) {
    process.stderr.write(`[nmh] 설정 재읽기 실패, 재시도: ${error?.message ?? error}\n`);
    setTimeout(connectApp, 1500);
    return;
  }
  try {
    socket = new WebSocket(config.ws_url);
  } catch (error) {
    process.stderr.write(`[nmh] ws 초기화 실패: ${error?.message}\n`);
    setTimeout(connectApp, 1500);
    return;
  }
  socket.on('open', () => {
    socket.send(JSON.stringify({ auth: config.token, host: true, v: 1, extension_id: originExtId }));
    while (pendingToApp.length) sendApp(pendingToApp.shift());
    process.stderr.write('[nmh] app ws connected\n');
  });
  socket.on('message', (data) => {
    let msg;
    try {
      msg = JSON.parse(String(data));
    } catch {
      process.stderr.write('[nmh] app frame parse fail\n');
      return;
    }
    if (msg && typeof msg === 'object' && msg.v === 1) {
      try {
        sendBrowser(msg);
      } catch (error) {
        process.stderr.write(`[nmh] browser write fail ${error?.message}\n`);
      }
    }
  });
  socket.on('error', (error) => process.stderr.write(`[nmh] ws error ${error?.message}\n`));
  socket.on('close', () => {
    setTimeout(connectApp, 1500);
  });
}

connectApp();
process.on('SIGTERM', () => process.exit(0));
