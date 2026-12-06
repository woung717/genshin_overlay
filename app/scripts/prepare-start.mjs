// Development launch: use only the repository venv and bundled game-data assets.
import { existsSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
const appRoot=path.resolve(import.meta.dirname,'..');
const repoRoot=path.dirname(appRoot);
const python=path.join(repoRoot,'.venv',process.platform==='win32'?'Scripts/python.exe':'bin/python');
function fail(message){console.error('\n실행 준비 실패: '+message);process.exit(1);}
if(!existsSync(python))fail('프로젝트 .venv가 없습니다. README.md의 환경 준비 명령을 확인해 주세요.');
const check=spawnSync(python,['-c','import cv2, numpy, websockets, mss'],{cwd:appRoot,encoding:'utf8'});
if(check.status!==0)fail('프로젝트 .venv 의존성이 부족합니다. .venv의 python으로 engine/requirements.txt를 설치해 주세요.\n'+(check.stderr??''));
const dataDir=path.join(appRoot,'game-data');
for(const file of ['teyvat_full_map.png','data/map_index.npz','data/floor_index.npz','data/floors.json','templates']){
  if(!existsSync(path.join(dataDir,file)))fail('기준 지도 데이터가 없습니다: '+file+' (app/game-data 자산을 확인해 주세요)');
}
await import('./ensure-native.mjs');
if(!process.env.npm_execpath)fail('npm start로 실행해 주세요.');
const build=spawnSync(process.execPath,[process.env.npm_execpath,'run','build'],{cwd:appRoot,stdio:'inherit'});
if(build.status!==0)fail('앱 빌드 실패. 위 오류를 확인해 주세요.');
const pack=spawnSync(process.execPath,[path.join(appRoot,'scripts','pack-extension.mjs')],{cwd:appRoot,stdio:'inherit'});
if(pack.status!==0)fail('확장 패키징 실패. 위 오류를 확인해 주세요.');
// Native Host 등록은 자동으로 하지 않는다. 설정 창 또는 트레이 메뉴의
// '브라우저 확장 설치'에서 사용자가 선택할 때만 실행한다(수동: npm run ext:install).
console.log('\n준비 완료. 설정 창에서 게임 창을 선택하고 캡처 시작을 누르세요. 브라우저 확장은 설정 창 또는 트레이 메뉴에서 선택 설치할 수 있습니다.');
