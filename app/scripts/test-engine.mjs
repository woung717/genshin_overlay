import { spawnSync } from 'node:child_process';
import path from 'node:path';
const root=path.resolve(import.meta.dirname,'../..');
const python=path.join(root,'.venv',process.platform==='win32'?'Scripts/python.exe':'bin/python');
const result=spawnSync(python,['-m','pytest',path.join(root,'app/engine/tests'),'-q'],{cwd:root,stdio:'inherit'});
if(result.error)console.error('프로젝트 .venv Python 실행 실패:',result.error.message);
process.exit(result.status??1);
