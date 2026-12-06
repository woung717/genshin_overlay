// Windows 포터블 런타임에서 실행에 쓰이지 않는 파일만 제거한다.
// - numpy 테스트, f2py, 타입 스텁(.pyi), C 헤더, 임포트 라이브러리(.lib)
// - cv2 샘플 데이터(haarcascade)와 동영상(FFmpeg) 백엔드
// - f2py 실행 스크립트(bin/)
// 엔진은 SIFT/ORB/템플릿 매칭/이미지 읽기만 사용하므로 위 항목은 필요 없다.
import { readdirSync, rmSync, statSync } from 'node:fs';
import path from 'node:path';

const REMOVE_DIRS = new Set([
  'numpy/f2py',
  'numpy/_pyinstaller',
  'numpy/_core/include',
  'cv2/data',
  'bin',
]);

export function pruneSitePackages(sitePackages) {
  if (!statSync(sitePackages).isDirectory()) {
    throw new Error(`site-packages 경로가 아닙니다: ${sitePackages}`);
  }

  let removed = 0;
  const remove = (target) => {
    rmSync(target, { recursive: true, force: true });
    removed += 1;
  };

  const visit = (dir) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      const rel = path.relative(sitePackages, full).split(path.sep).join('/');

      if (entry.isDirectory()) {
        // numpy 하위 tests만 제거한다. numpy/testing 패키지 자체는 런타임에 쓰일 수 있어 남긴다.
        if (REMOVE_DIRS.has(rel) || (entry.name === 'tests' && rel.startsWith('numpy/'))) {
          remove(full);
          continue;
        }
        visit(full);
        continue;
      }

      if (entry.name.endsWith('.pyi') || entry.name.endsWith('.lib') || /^opencv_videoio_ffmpeg.*\.dll$/i.test(entry.name)) {
        remove(full);
      }
    }
  };

  visit(sitePackages);
  return { removed };
}
