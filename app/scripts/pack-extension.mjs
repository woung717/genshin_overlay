// 확장 패키징: extension/dist와 manifest를 unpacked layout으로 모은다.
import { cpSync, mkdirSync, rmSync, writeFileSync, readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '..');
const out = path.join(root, 'dist-extension');
const manifestPath = path.join(root, 'extension', 'manifest.json');
const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
const extensionId = manifest.key
  ? [...createHash('sha256').update(Buffer.from(manifest.key, 'base64')).digest('hex').slice(0, 32)]
      .map((digit) => String.fromCharCode(97 + Number.parseInt(digit, 16))).join('')
  : '(manifest key 없음)';

rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });
cpSync(path.join(root, 'extension', 'dist'), out, { recursive: true });
cpSync(manifestPath, path.join(out, 'manifest.json'));
writeFileSync(path.join(out, 'LOADING.md'), [
  '# unpacked extension 로딩 (Chrome / Edge)',
  '',
  `고정 확장 ID: \`${extensionId}\``,
  '',
  '1. 앱의 트레이 메뉴 **브라우저 확장 설치…** 또는 설정 창의 **브라우저 확장 (Chrome / Edge) — 선택 설치**를 누른다.',
  '   (자동 등록하지 않는다. 개발 실행도 같은 메뉴가 `app/dist-extension`을 사용한다.)',
  '2. Chrome은 `chrome://extensions`, Edge는 `edge://extensions`를 연다.',
  '3. 개발자 모드를 켜고 **압축해제된 확장 프로그램을 로드**로 이 폴더를 선택한다.',
  '4. `https://act.hoyolab.com/ys/app/interactive-map/`를 열고 HoYoLAB에 로그인한다.',
  '5. 페이지를 새로고침한 뒤 Genshin Overlay 앱의 설정 창에서 **HoYoLAB 계정 연결**을 누른다.',
  '',
  '포터블 폴더를 옮긴 뒤에는 앱을 다시 실행하면 레지스트리 경로가 새 위치로 갱신된다.',
  '브라우저를 완전히 종료했다가 다시 열어야 Native Host 변경이 반영된다.',
  '',
  '앱과 브라우저 확장은 Native Messaging(`app.genshinoverlay.overlay`)으로 연결된다. 기본적으로 쿠키·비밀번호는 확장이나 앱으로 전달되지 않는다. 예외적으로 앱의 HoYoLAB 지도 창 자동 로그인을 켠 경우에만, 앱 요청 시 HoYoLAB 인증 쿠키를 로컬 Native Messaging으로 전달하며 앱 로그/DB에는 남기지 않는다.',
].join('\n'));
console.log(`extension packed: ${out} (${extensionId})`);
