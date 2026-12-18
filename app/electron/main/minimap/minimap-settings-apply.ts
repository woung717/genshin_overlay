// 미니맵 자동 보정/리사이즈/표시 설정 적용.
import type { MinimapMessage, MinimapCorrectionMessage, MinimapCloseVerificationMessage, MinimapResyncMessage } from '../../data/protocol/protocol';
import { log } from '../../data/db';
import { minimapScaleToReference, minimapScaleKey } from '../../map/minimap/scale';
import { playerFromMinimapTrack } from '../../map/minimap/pose';
import { calibrationPlayer, anchorFromMinimapCalibration, minimapCloseVerificationPose } from '../../map/minimap/place';
import { minimapCorrectionAccepted, snapMinimapScaleFactor, minimapCorrectionPose } from '../../map/minimap/snap';
import type { MinimapTrack } from '../../map/minimap/types';
import { nextMinimapHeading } from '../../hoyolab/hoyolab-map';
import { minimapSettings } from './minimap-runtime-state';
import { broadcastMinimapState } from './minimap-state-payload';
import { minimapCaptureWidth, minimapScaleFor } from './minimap-pose-projection';
import { clearMinimapRoster, invalidateMarkerDataCaches, pushMarkers, resetMarkerPresentationCaches } from './minimap-roster-push';
import { commitMinimapAnchor } from './minimap-anchor-state';
import { notifyEngineMinimapAnchor } from './engine-anchor-sync';
import type { MinimapSettingsState } from '../../main-types';
import { positiveInt } from '../../data/number-guards';
import { S } from '../../main-state';

interface AutoCalibrationInput {
  mapId: number;
  scale: number;
  ax: number;
  ay: number;
  calFloor: number | null;
  storedScale: number;
  track: MinimapTrack;
}

export function buildMinimapAutoStatus(
  state: NonNullable<typeof S.minimapAutoStatus>['state'],
  scale: number | null,
  metrics: { inliers?: unknown; score?: unknown },
  reason: string | null,
) {
  return {
    state,
    scale,
    inliers: Number.isFinite(metrics.inliers) ? Number(metrics.inliers) : null,
    score: Number.isFinite(metrics.score) ? Number(metrics.score) : null,
    reason,
    at: Date.now(),
  };
}

function correctionMaxShift(msg: MinimapMessage): number {
  const radius = Number(msg.circle.radius);
  return Number.isFinite(radius) && radius > 0 ? radius * 4 : 400;
}

function logAutoCalibrationFailure(cal: NonNullable<MinimapMessage['calibration']>): false {
  S.minimapAutoStatus = buildMinimapAutoStatus('failed', null, cal, '지형 일치 부족');
  log(S.db, 'warn', 'minimap', `자동 보정 실패 reason=${cal.reason ?? '-'} inliers=${cal.inliers ?? '-'} score=${cal.score ?? '-'}`);
  broadcastMinimapState();
  return false;
}

function parseCalibrationCoreFields(cal: NonNullable<MinimapMessage['calibration']>): { mapId: number; scale: number; ax: number; ay: number } | null {
  const mapId = cal.map_id;
  const scale = Number(cal.scale);
  const ax = Number(cal.anchor_x);
  const ay = Number(cal.anchor_y);
  if (!positiveInt(mapId)) return null;
  if (!Number.isFinite(scale) || scale < .1 || scale > 8) return null;
  if (!Number.isFinite(ax) || !Number.isFinite(ay)) return null;
  return { mapId, scale, ax, ay };
}

function calibrationAnchorMatches(mapId: number, calFloor: number | null): boolean {
  if (!S.minimapAnchor) return true;
  return S.minimapAnchor.mapId === mapId && (S.minimapAnchor.floor ?? null) === calFloor;
}

function parseAutoCalibrationInput(cal: NonNullable<MinimapMessage['calibration']>): AutoCalibrationInput | null {
  const core = parseCalibrationCoreFields(cal);
  if (!core) return null;
  // 현재 캡처 폭 기준 배율을 1920px 기준으로 정규화해 저장한다.
  const storedScale = minimapScaleToReference(core.scale, minimapCaptureWidth());
  if (storedScale === null) return null;
  const calFloor = positiveInt(cal.floor_id) ? cal.floor_id : null;
  if (!calibrationAnchorMatches(core.mapId, calFloor)) return null;
  const track = S.minimapTrack ?? { dx: Number(cal.dx) || 0, dy: Number(cal.dy) || 0 };
  return { ...core, calFloor, storedScale, track };
}

function resolveCalibratedPlayer(cal: NonNullable<MinimapMessage['calibration']>, input: AutoCalibrationInput): { x: number; y: number } | null {
  // 플레이어 마커로 잡은 기준(또는 사용자가 직접 잡은 기준)은 지도가 열린
  // 순간에는 정확하다. 그러나 지도를 닫은 뒤 첫 미니맵 프레임까지의 이동은
  // 엔진 세션 리셋으로 LK에 남지 않는다. 보정의 delta가 그 이동을 감지하면
  // SIFT가 찾은 현재 중심을 쓰고, 작으면 정확한 기존 앵커를 유지한다.
  const measuredPlayer = { x: input.ax, y: input.ay };
  if (!((S.minimapAnchorSource === 'player' || S.minimapAnchorSource === 'manual') && S.minimapAnchor)) return measuredPlayer;
  const current = playerFromMinimapTrack(S.minimapAnchor, input.track, minimapScaleFor(input.mapId, input.calFloor));
  const delta = Number.isFinite(Number(cal.delta)) ? Number(cal.delta) : null;
  return calibrationPlayer(current, measuredPlayer, delta);
}

function applyAutoCalibrationResult(
  cal: NonNullable<MinimapMessage['calibration']>,
  input: AutoCalibrationInput,
  anchor: { mapId: number; x: number; y: number },
  settings: MinimapSettingsState,
): void {
  const previous = S.minimapAnchor;
  saveMinimapSettings({
    ...settings,
    scaleByMap: { ...settings.scaleByMap, [minimapScaleKey(input.mapId, input.calFloor)]: S.roundScale(input.storedScale) },
  });
  commitMinimapAnchor({ anchor: { ...anchor, floor: input.calFloor }, source: 'auto', invalidateCaches: true });
  S.minimapAutoStatus = buildMinimapAutoStatus('applied', S.roundScale(input.scale), cal, null);
  log(S.db, 'info', 'minimap', `자동 보정 적용 map=${input.mapId} floor=${input.calFloor ?? '-'} scale=${input.scale.toFixed(3)} anchor=${Math.round(anchor.x)},${Math.round(anchor.y)} measured=${Math.round(input.ax)},${Math.round(input.ay)} delta=${cal.delta ?? '-'} inliers=${cal.inliers ?? '-'} score=${cal.score ?? '-'}${previous ? ` old=${Math.round(previous.x)},${Math.round(previous.y)}` : ''}`);
  notifyEngineMinimapAnchor('auto', true);
  broadcastMinimapState();
  pushMarkers(false);
}

/** 큰 지도 이미지로 계산한 자동 보정값을 앵커·배율에 적용한다. */
export function applyMinimapCalibration(cal: NonNullable<MinimapMessage['calibration']>): boolean {
  const settings = minimapSettings();
  if (!settings.auto || S.mapOpen) return false;
  if (!cal.ok) return logAutoCalibrationFailure(cal);
  const input = parseAutoCalibrationInput(cal);
  if (!input) return false;
  const calibratedPlayer = resolveCalibratedPlayer(cal, input);
  if (!calibratedPlayer) return false;
  const anchor = anchorFromMinimapCalibration(input.mapId, calibratedPlayer, input.track, input.scale);
  if (!anchor) return false;
  applyAutoCalibrationResult(cal, input, anchor, settings);
  return true;
}

function correctionSessionAccepted(correction: MinimapCorrectionMessage, msg: MinimapMessage): boolean {
  // 보정은 같은 엔진 세션의 참조 프레임에서만 유효하다.
  if (correction.reference_session !== S.minimapSession || S.minimapSession !== msg.session) return false;
  if (S.minimapCorrectionSession !== S.minimapSession) {
    S.minimapCorrectionSession = S.minimapSession;
    S.minimapCorrectionId = -1;
  }
  return minimapCorrectionAccepted(S.minimapCorrectionSession, S.minimapCorrectionId, S.minimapSession, correction.id);
}

function correctionMatchesAnchor(correction: MinimapCorrectionMessage, anchor: NonNullable<typeof S.minimapAnchor>): boolean {
  if (correction.map_id != null && correction.map_id !== anchor.mapId) return false;
  if (correction.floor_id != null && (anchor.floor ?? null) !== correction.floor_id) return false;
  return true;
}

interface CorrectionPoseResult {
  next: NonNullable<ReturnType<typeof minimapCorrectionPose>>;
  factor: number;
  scale: number;
  storedScale: number;
}

function computeCorrectionPose(correction: MinimapCorrectionMessage, msg: MinimapMessage, anchor: NonNullable<typeof S.minimapAnchor>): CorrectionPoseResult | null {
  const scale = minimapScaleFor(anchor.mapId, anchor.floor);
  const factor = snapMinimapScaleFactor(correction.scale_factor);
  if (factor === null) return null;
  const maxShift = correctionMaxShift(msg);
  // 앵커 출처와 무관하게 체커가 측정한 참조 프레임 대비 이동량을 적용한다.
  // 예전에는 player/manual 앵커에서 위치 보정을 버리고 앱의 LK 누적량만으로
  // 재기준화했다. 보정 패킷의 dx/dy는 엔진이 이미 0으로 리셋한 뒤라 앱의
  // 누적량은 한 프레임 뒤처지고, 체커가 측정한 위치 오차까지 버려져 이동할
  // 때마다 오차가 쌓였다. 그래서 플레이어가 실제보다 느리게 움직이고 마커가
  // 이동 방향으로 밀려 보였다. centerShift는 절대 위치가 아니라 참조 프레임
  // 대비 상대 이동이므로 플레이어/수동 기준의 정확한 앵커를 덮어쓰지 않는다.
  const next = minimapCorrectionPose(anchor, correction.reference_track, scale, {
    scaleFactor: factor,
    centerShift: correction.center_shift,
    maxCenterShift: maxShift,
  });
  if (!next) return null;
  const storedScale = minimapScaleToReference(next.scale, minimapCaptureWidth());
  if (storedScale === null) return null;
  return { next, factor, scale, storedScale };
}

function applyAcceptedCorrection(
  correction: MinimapCorrectionMessage,
  settings: MinimapSettingsState,
  pose: CorrectionPoseResult,
  source: typeof S.minimapAnchorSource,
): boolean {
  const previousAnchor = S.minimapAnchor;
  if (!previousAnchor) return false;
  const previousScale = pose.scale;
  const scaleChanged = Math.abs(pose.next.scale - previousScale) > 1e-6;
  const key = minimapScaleKey(previousAnchor.mapId, previousAnchor.floor);
  commitMinimapAnchor({ anchor: pose.next.anchor, source, track: pose.next.track });
  S.minimapCorrectionId = correction.id;
  const rounded = S.roundScale(pose.storedScale);
  if (settings.scaleByMap[key] !== rounded) {
    saveMinimapSettings({ ...settings, scaleByMap: { ...settings.scaleByMap, [key]: rounded } });
  }
  S.minimapAutoStatus = buildMinimapAutoStatus('applied', S.roundScale(pose.next.scale), correction, '동적 배율 보정');
  if (scaleChanged) {
    // 배율이 바뀌면 마커의 원 반경·투영이 모두 달라진다. 위치만 바뀐 작은
    // 보정은 기존 로스터의 markers:shift fast path가 처리한다.
    resetMarkerPresentationCaches();
  }
  log(S.db, 'info', 'minimap', `동적 보정 적용 id=${correction.id} method=${correction.method} map=${pose.next.anchor.mapId} floor=${pose.next.anchor.floor ?? '-'} scale=${pose.next.scale.toFixed(3)} z=${pose.factor.toFixed(3)} shift=${correction.center_shift[0].toFixed(1)},${correction.center_shift[1].toFixed(1)} inliers=${correction.inliers} anchor=${Math.round(pose.next.anchor.x)},${Math.round(pose.next.anchor.y)} delta=${Math.round(previousAnchor.x - pose.next.anchor.x)},${Math.round(previousAnchor.y - pose.next.anchor.y)} oldScale=${previousScale.toFixed(3)} source=${source} scaleChanged=${scaleChanged}`);
  notifyEngineMinimapAnchor(source, false);
  return true;
}

/** 표시 중 배율 변화/위치 오차를 엔진 주기 체커가 보정한 결과를 적용한다. */
export function applyMinimapCorrection(correction: MinimapCorrectionMessage, msg: MinimapMessage): boolean {
  const settings = minimapSettings();
  if (!settings.auto || !settings.dynamicScale || S.mapOpen) return false;
  const anchor = S.minimapAnchor;
  if (!anchor || !msg.visible || msg.lost) return false;
  if (!correctionSessionAccepted(correction, msg)) return false;
  if (!correctionMatchesAnchor(correction, anchor)) return false;
  const pose = computeCorrectionPose(correction, msg, anchor);
  if (!pose) return false;
  const source = S.minimapAnchorSource;
  return applyAcceptedCorrection(correction, settings, pose, source);
}

function saveCloseVerificationScale(nextScale: number): void {
  const stored = minimapScaleToReference(nextScale, minimapCaptureWidth());
  if (stored === null) return;
  const settings = minimapSettings();
  const key = minimapScaleKey(S.minimapAnchor?.mapId ?? 0, S.minimapAnchor?.floor ?? null);
  const rounded = S.roundScale(stored);
  if (settings.scaleByMap[key] === rounded) return;
  saveMinimapSettings({ ...settings, scaleByMap: { ...settings.scaleByMap, [key]: rounded } });
}

function applyCloseVerificationScaleChange(nextScale: number, previousScale: number): void {
  if (Math.abs(nextScale - previousScale) <= 1e-6) return;
  // 배율이 바뀌면 마커 투영과 원 반경이 모두 달라진다.
  resetMarkerPresentationCaches();
}

function applyCloseVerificationAnchor(next: NonNullable<ReturnType<typeof minimapCloseVerificationPose>>, floor: number | null): void {
  commitMinimapAnchor({ anchor: { ...next.anchor, floor }, track: next.track });
}

function closeVerificationStatus(nextScale: number, verification: MinimapCloseVerificationMessage) {
  return buildMinimapAutoStatus('applied', S.roundScale(nextScale), verification, '지도 닫힘 위치 확인');
}

function formatShiftValue(value: number | undefined): string {
  return value === undefined ? '-' : value.toFixed(1);
}

function closeVerificationShiftText(verification: MinimapCloseVerificationMessage): string {
  const shift = verification.center_shift;
  const x = formatShiftValue(shift?.[0]);
  const y = formatShiftValue(shift?.[1]);
  return `${x},${y}`;
}

function closeVerificationAnchorText(): string {
  const anchor = S.minimapAnchor;
  const mapId = anchor?.mapId;
  const floor = anchor?.floor ?? '-';
  const x = Math.round(anchor?.x ?? 0);
  const y = Math.round(anchor?.y ?? 0);
  return `map=${mapId} floor=${floor} anchor=${x},${y}`;
}

function closeVerificationPreviousText(previous: typeof S.minimapAnchor): string {
  if (!previous) return '-';
  return `${Math.round(previous.x)},${Math.round(previous.y)}`;
}

function closeVerificationLog(
  verification: MinimapCloseVerificationMessage,
  nextScale: number,
  previous: typeof S.minimapAnchor,
): string {
  const inliers = verification.inliers ?? '-';
  return `지도 닫힘 위치 확인 ${closeVerificationAnchorText()} shift=${closeVerificationShiftText(verification)} inliers=${inliers} old=${closeVerificationPreviousText(previous)} scale=${nextScale.toFixed(3)}`;
}

/**
 * 지도 닫힘 지형 비교 결과를 지도가 닫힌 순간의 앵커에 적용한다.
 * 엔진이 측정한 center_shift는 열기 직전 프레임 대비 현재 지형 이동량이므로,
 * 플레이어 위치는 그 반대 방향으로 이동한다.
 */
export function applyMinimapCloseVerification(verification: MinimapCloseVerificationMessage, msg: MinimapMessage): boolean {
  const anchor = S.minimapCloseAnchor;
  const track = S.minimapCloseTrack;
  const scale = S.minimapCloseScale;
  if (!anchor || !track || !(scale > 0)) return false;
  const next = minimapCloseVerificationPose(anchor, track, scale, {
    ok: true,
    scaleFactor: verification.scale_factor,
    centerShift: verification.center_shift,
  }, correctionMaxShift(msg));
  if (!next) return false;
  const previous = S.minimapAnchor;
  const previousScale = minimapScaleFor(anchor.mapId, anchor.floor);
  applyCloseVerificationAnchor(next, anchor.floor ?? null);
  saveCloseVerificationScale(next.scale);
  applyCloseVerificationScaleChange(next.scale, previousScale);
  S.minimapAutoStatus = closeVerificationStatus(next.scale, verification);
  log(S.db, 'info', 'minimap', closeVerificationLog(verification, next.scale, previous));
  notifyEngineMinimapAnchor(S.minimapAnchorSource, true);
  return true;
}

export function saveMinimapSettings(next: MinimapSettingsState): void {
  S.minimapSettingsCache = next;
  S.persist.setSetting('minimap', next);
}

function resyncAccepted(resync: MinimapResyncMessage, msg: MinimapMessage, anchor: NonNullable<typeof S.minimapAnchor>): boolean {
  if (resync.session !== S.minimapSession || msg.session !== S.minimapSession) return false;
  if (resync.map_id !== anchor.mapId) return false;
  if ((resync.floor_id ?? null) !== (anchor.floor ?? null)) return false;
  if (![resync.x, resync.y, resync.scale].every((v) => Number.isFinite(Number(v)))) return false;
  if (resync.captured_at !== undefined && Date.now() - resync.captured_at > S.RESYNC_STALE_MS) return false;
  return true;
}

/**
 * 미니맵을 atlas 지도 이미지와 대조해 얻은 절대 위치를 앵커에 적용한다.
 * 엔진이 이미 같은 패킷에서 추적 dx·dy를 0으로 재기준화했으므로, 앱도 앵커와
 * 추적값을 함께 교체해야 이후 이동량이 중복 반영되지 않는다.
 */
export function applyMinimapResync(resync: MinimapResyncMessage, msg: MinimapMessage): boolean {
  // 자동 보정/동적 보정과 동일하게 자동 조정(auto)만 게이트한다. enabled는 표시/입력 활성화 담당.
  if (!minimapSettings().auto) return false;
  const anchor = S.minimapAnchor;
  if (!anchor) return false;
  if (!resyncAccepted(resync, msg, anchor)) return false;
  const previous = anchor;
  const engineShift = Math.hypot(Number(resync.shift[0]), Number(resync.shift[1]));
  const currentScale = minimapScaleFor(resync.map_id, resync.floor_id ?? null);
  commitMinimapAnchor({
    anchor: { mapId: resync.map_id, floor: resync.floor_id ?? null, x: resync.x, y: resync.y },
    track: { dx: 0, dy: 0 },
  });
  S.minimapAutoStatus = buildMinimapAutoStatus('applied', S.roundScale(currentScale), resync, '지도 이미지 위치 보정');
  // 앵커가 바뀌면 미니맵 로스터/마커 투영도 새 위치 기준으로 다시 계산한다.
  resetMarkerPresentationCaches();
  log(S.db, 'info', 'minimap', `지도 이미지 위치 보정 적용 id=${resync.id} map=${resync.map_id} floor=${resync.floor_id ?? '-'} anchor=${Math.round(previous.x)},${Math.round(previous.y)}->${Math.round(resync.x)},${Math.round(resync.y)} shift=${engineShift.toFixed(1)} inliers=${resync.inliers} score=${resync.score.toFixed(2)} scale=${resync.scale.toFixed(3)}`);
  return true;
}

function shouldUpdateMinimapHeading(previous: MinimapTrack | null, msg: MinimapMessage, sessionChanged: boolean, wasVisible: boolean): previous is MinimapTrack {
  if (!previous || sessionChanged || !wasVisible || !msg.visible || msg.lost) return false;
  // 보정 패킷은 dx/dy 기준을 0으로 재설정하므로 방향 계산에서 제외한다.
  return !(msg.calibration || msg.correction || msg.close_verify || msg.resync);
}

/** 미니맵 지형 이동 증분으로 캐릭터 방향 화살표를 갱신한다. 정지 중에는 마지막 방향 유지. */
export function updateMinimapHeading(previous: MinimapTrack | null, msg: MinimapMessage, sessionChanged: boolean, wasVisible: boolean): void {
  if (!shouldUpdateMinimapHeading(previous, msg, sessionChanged, wasVisible)) return;
  const next = nextMinimapHeading(
    S.minimapHeadingVector,
    msg.dx - previous.dx,
    msg.dy - previous.dy,
  );
  if (!next) return;
  S.minimapHeadingVector = next.vector;
  S.minimapHeadingDeg = next.heading;
}
