// HoYoLAB 셀프테스트 샘플 판정과 결과 기록.
import fs from 'node:fs';
import { reportError } from '../../support/errorhandler';
import { exitApp } from '../runtime/app-lifecycle';
import type { SelftestSample } from '../../main-types';
import { S } from '../../main-state';

function isPositiveSample(s: SelftestSample): boolean {
  if (s.markerCount <= 0 || s.screenMarkerCount <= 0 || s.pixiVisible <= 0) return false;
  if (!s.located || !s.mapOpen) return false;
  if (!s.canvasCss || s.canvasCss.w <= 0 || s.canvasCss.h <= 0) return false;
  if (!s.canvasBacking || s.canvasBacking.w < s.canvasCss.w) return false;
  return s.canvasBacking.resolution >= 1;
}

function isInitializedScene(s: SelftestSample): boolean {
  if (s.pixiVisible < 0) return false;
  return s.canvasCss !== null && s.canvasCss.w > 0 && s.canvasCss.h > 0;
}

function positiveCanvasMatchesGame(s: SelftestSample): boolean {
  return s.canvasCss?.w === S.gameContent.width && s.canvasCss?.h === S.gameContent.height;
}

function hasZeroBetweenPositives(s: SelftestSample, positives: SelftestSample[]): boolean {
  return positives.some((p) => p.t < s.t) && positives.some((p) => p.t > s.t);
}

function hasPositiveBefore(s: SelftestSample, positives: SelftestSample[]): boolean {
  return positives.some((p) => p.t < s.t);
}

function isLocationFailureSample(s: SelftestSample): boolean {
  return s.mapOpen && !s.located && zeroShown(s);
}

function isCloseResetSample(s: SelftestSample, positives: SelftestSample[]): boolean {
  if (s.mapOpen || !zeroShown(s)) return false;
  return hasPositiveBefore(s, positives);
}

function isEndZeroSample(s: SelftestSample | null): boolean {
  if (!s) return false;
  return !s.mapOpen && zeroShown(s);
}

interface SelftestEvidence {
  positives: SelftestSample[];
  canvasOk: boolean;
  firstZeroOk: boolean;
  firstPositiveIdx: number;
  failureSamples: SelftestSample[];
  explicitFailure: boolean;
  closeReset: boolean;
  endZeroOk: boolean;
  fencedErrorSamples: SelftestSample[];
  ok: boolean;
}

function selftestPassed(evidence: Omit<SelftestEvidence, 'ok'>): boolean {
  if (!evidence.firstZeroOk) return false;
  if (!evidence.canvasOk) return false;
  if (evidence.positives.length <= 0) return false;
  if (!evidence.explicitFailure) return false;
  if (!evidence.closeReset) return false;
  if (!evidence.endZeroOk) return false;
  if (evidence.fencedErrorSamples.length !== 0) return false;
  return S.rendererConsoleErrors.length === 0;
}

function evaluateSelftestEvidence(): SelftestEvidence {
  const samples = S.selftestSamples;
  // 객판 증거 기준: DOM 히트 target + Pixi renderer 쪽 모두 화면안 마커 > 0 이어야 한다.
  // canvas는 CSS 크기 > 0이고 backing(resolution 적용)이 CSS 크기 이상이어야 한다.
  const positives = samples.filter(isPositiveSample);
  const canvasOk = positives.length > 0 && positives.every(positiveCanvasMatchesGame);
  // Pixi initializes asynchronously: -1 means no renderer observation yet,
  // not a nonzero marker count. The first initialized scene must still be empty.
  const first = samples.find(isInitializedScene) ?? null;
  const last = samples.length > 0 ? samples[samples.length - 1] : null;
  const firstZeroOk = first ? zeroShown(first) : false;
  const firstPositiveIdx = samples.findIndex((s) => positives.length > 0 && s === positives[0]);
  // 실험: 양수 이후 지도가 열린 채 추적 실패.Selenium 찾기(mapOpen && !located && 모든 개수 0)
  // fixture의 content=noise 장면이 명시적으로 만든 상태여야 한다(닫힘 hysteresis 중간 우연 통과 금지).
  const failureSamples = samples.filter(isLocationFailureSample);
  const explicitFailure = failureSamples.some((s) => hasZeroBetweenPositives(s, positives));
  // 지도 닫힘 완료: 양수 이후 mapOpen=false 로 전환되어 모든 개수 0
  const closeReset = samples.some((s) => isCloseResetSample(s, positives));
  const endZeroOk = isEndZeroSample(last);
  const fencedErrorSamples = samples.filter((s) => s.error !== null);
  const base = { positives, canvasOk, firstZeroOk, firstPositiveIdx, failureSamples, explicitFailure, closeReset, endZeroOk, fencedErrorSamples };
  return { ...base, ok: selftestPassed(base) };
}

function positiveMarkerRange(positives: SelftestSample[]): [number, number] | null {
  if (!positives.length) return null;
  return [Math.min(...positives.map((p) => p.markerCount)), Math.max(...positives.map((p) => p.markerCount))];
}

function buildSelftestResult(evidence: ReturnType<typeof evaluateSelftestEvidence>) {
  const { positives, canvasOk, firstZeroOk, firstPositiveIdx, failureSamples, explicitFailure, closeReset, endZeroOk, fencedErrorSamples, ok } = evidence;
  return {
    ok,
    samples: S.selftestSamples,
    rendererErrors: S.rendererConsoleErrors,
    evidence: {
      firstZero: firstZeroOk,
      positiveSampleCount: positives.length,
      positiveMarkerRange: positiveMarkerRange(positives),
      firstPositiveIdx,
      canvasSized: canvasOk,
      expectedCanvasCss: { w: S.gameContent.width, h: S.gameContent.height },
      canvasCssSample: positives[0]?.canvasCss ?? null,
      canvasBackingSample: positives[0]?.canvasBacking ?? null,
      explicitFailureAfterPositive: explicitFailure,
      locationFailureSampleCount: failureSamples.length,
      openedWithoutLocationCount: failureSamples.length,
      closedResetAfterPositive: closeReset,
      endZero: endZeroOk,
      probeFailureCount: fencedErrorSamples.length,
    },
  };
}

function writeSelftestResult(result: ReturnType<typeof buildSelftestResult>): boolean {
  const out = process.env.GENSHIN_OVERLAY_SELFTEST_OUT;
  if (!out) return true;
  try {
    fs.writeFileSync(out, JSON.stringify(result, null, 2), { mode: 0o600 });
    return true;
  } catch (e) {
    reportError('selftest 결과 기록 실패', e);
    exitApp(3);
    return false;
  }
}

function selftestSummaryLine(result: ReturnType<typeof buildSelftestResult>, evidence: ReturnType<typeof evaluateSelftestEvidence>): string {
  return `SELFTEST_${result.ok ? 'OK' : 'FAIL'}. samples=${S.selftestSamples.length} posSamples=${evidence.positives.length} probeFail=${evidence.fencedErrorSamples.length} errors=${S.rendererConsoleErrors.length}`;
}

export function finishSelftest(): void {
  const evidence = evaluateSelftestEvidence();
  const result = buildSelftestResult(evidence);
  if (!writeSelftestResult(result)) return;
  console.log(selftestSummaryLine(result, evidence));
  exitApp(result.ok ? 0 : 3);
}

export function zeroShown(s: SelftestSample): boolean {
  return s.markerCount === 0 && s.screenMarkerCount === 0 && s.pixiVisible === 0;
}
