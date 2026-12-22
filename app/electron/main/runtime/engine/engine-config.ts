// 엔진 실행 설정과 데이터 경로 해석.
import path from 'node:path';
import fs from 'node:fs';
import { calibrationEnabled } from '../calibration/calibration-apply';
import { minimapSettings } from '../../minimap/minimap-runtime-state';
import { S } from '../../../main-state';
import type { ConfigureCommand } from '../../../data/protocol/protocol-commands';

export function currentEngineConfig(): ConfigureCommand['config'] {
  return {
    template_dir: resolveDataPath('templates'),
    index_paths: {
      map: resolveDataPath('data/map_index.npz'),
      floors: resolveDataPath('data/floor_index.npz'),
      floors_json: resolveDataPath('data/floors.json'),
    },
    atlas_path: resolveDataPath('teyvat_full_map.png'),
    capture_source: S.currentSource,
    // fixture(셀프테스트 합성 프레임 재생)는 기존 30fps 케이던스를 유지하고 실사용 window만 10fps.
    fps: S.currentSource === 'fixture' ? 30 : 10,
    // 미니맵 이동 추적 캡처 fps. 기본 20, 설정에서 최대 60까지 조절한다.
    minimap_fps: minimapSettings().fps,
    settle_ms:20,
    fixture_dir: path.join(S.APP_ROOT, 'fixtures'),
    fixture_manifest: path.join(S.APP_ROOT, 'fixtures', process.argv.some(a => ['--selftest-input','--selftest-profiles','--selftest-profiles-restore'].includes(a)) ? 'input-manifest.json' : 'manifest.json'),
    window_hint: S.windowTitleHint,
    capture_excludes_overlay: process.platform === 'win32',
    // 지도 아이콘 보정이 꺼져 있으면 엔진도 검출을 돌리지 않는다(설정 토글과 동기화).
    map_icons_enabled: calibrationEnabled(),
    minimap_place_cache: minimapSettings().placeCache,
    minimap_place_dir: path.join(S.userDataDir, 'minimap-places'),
    map_regions_path: path.join(S.APP_ROOT, 'engine', 'map_regions.json'),
    // 0.72는 월드 HUD의 닫기·기어 아이콘 부분 일치(실측 0.72~0.782)까지
    // 지도 열림으로 확정해, 캐릭터 이동 중 마커가 반복해서 숨겨졌다.
    // 실제 지도 열림은 0.80 이상(1920px 실측 0.85~0.87)이므로 0.79로 올린다.
    tracker: { open_frames: 4, close_frames: 5, open_score: 0.79, close_score: 0.72, max_fps_when_idle: 4 },
  };
}

export function resolveDataPath(rel: string): string {
  // 패키징: Python(cv2)이 직접 읽어야 하므로 extraResources로 asar 밖에 둔 game-data를 쓴다.
  // 개발: app/game-data.
  const packaged = process.resourcesPath ? path.join(process.resourcesPath, 'game-data', rel) : '';
  return packaged && exists(packaged) ? packaged : path.join(S.APP_ROOT, 'game-data', rel);
}

export function exists(p: string): boolean {
  try { fs.accessSync(p); return true; } catch { return false; }
}

