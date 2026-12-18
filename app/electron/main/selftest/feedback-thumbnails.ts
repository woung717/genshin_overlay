// 피드백 셀프테스트 전용 합성 창 미리보기 픽스처.
import { nativeImage } from 'electron';
import { captureMacThumbnails } from '../../capture/macos-thumbnails';
import type { PreviewWindow, WindowThumbnail } from '../../capture/window-thumbnails';

const FEEDBACK_FIXTURE_RGBA = [40, 160, 90, 255, 40, 160, 90, 255, 40, 160, 90, 255, 40, 160, 90, 255];
const FEEDBACK_FIXTURE_WINDOW_ID = 'window:diagnostic-fixture:0';
const CGS_REQUIRE_INIT_FIXTURE_ERROR = 'Command failed: /synthetic/long/path/capture-macos --thumbnails Assertion failed: (did_initialize), function CGS_REQUIRE_INIT, file CGInitialization.c, line 44.';

function createFeedbackFixtureImage() {
  return nativeImage.createFromBitmap(Buffer.from(FEEDBACK_FIXTURE_RGBA), { width: 2, height: 2 });
}

function parseFeedbackFixtureWindows(input: string): Array<{ window_id?: string }> {
  try {
    const parsed = JSON.parse(input) as { windows?: unknown };
    if (!parsed || !Array.isArray(parsed.windows)) throw new Error('windows array missing');
    return parsed.windows as Array<{ window_id?: string }>;
  } catch (error) {
    throw new Error(`합성 창 목록 형식 오류: ${String(error)}`, { cause: error });
  }
}

function buildFeedbackFixtureResponse(input: string): string {
  const targets = parseFeedbackFixtureWindows(input);
  if (targets.some((w) => w.window_id === 'diagnostic-error')) throw new Error(CGS_REQUIRE_INIT_FIXTURE_ERROR);
  const image = createFeedbackFixtureImage();
  return JSON.stringify({
    ok: true,
    windows: targets.map((w) => ({
      ...w,
      image: 'data:image/jpeg;base64,' + image.toJPEG(65).toString('base64'),
      capturedAt: Date.now(),
      reason: null,
    })),
  });
}

function runFeedbackFixture(_file: string, input: string): Promise<string> {
  return Promise.resolve(buildFeedbackFixtureResponse(input));
}

export function createFeedbackFixtureThumbnails(): {
  direct: (windows: PreviewWindow[], signal?: AbortSignal) => Promise<WindowThumbnail[]>;
  sources: () => Promise<Array<{ id: string; thumbnail: ReturnType<typeof nativeImage.createFromBitmap> }>>;
} {
  return {
    direct: (windows, signal) => captureMacThumbnails('/synthetic-native', windows, { signal, run: runFeedbackFixture }),
    sources: () => Promise.resolve([{ id: FEEDBACK_FIXTURE_WINDOW_ID, thumbnail: createFeedbackFixtureImage() }]),
  };
}
