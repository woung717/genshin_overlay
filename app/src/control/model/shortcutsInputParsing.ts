// 단축키/입력 상태 응답 파싱: overlay:state 이벤트와 state:get input 스냅샷을 정규 형식으로 검증한다.
import { responseRecord } from './controlActions';
import type { StateSnapshot } from '../../../electron/main/runtime/state-snapshot';

type SnapshotInputStatus = Partial<StateSnapshot['input']>;

export interface InputStatus extends Omit<SnapshotInputStatus, 'protection' | 'elevation'> {
  armed?: boolean;
  protection?: { ok: boolean; error?: string };
  elevation?: { self?: boolean; game?: boolean | null } | null;
}

export interface InputStateResponse {
  shortcuts?: { toggle: string; quit: string };
  input?: InputStatus;
}

const INVALID_INPUT = Symbol('invalid-input-status');

type ParsedInputField = Partial<InputStatus> | typeof INVALID_INPUT;

function parseInputProtection(raw: Record<string, unknown>): InputStatus['protection'] | null | undefined {
  if (raw.protection !== undefined) {
    const record = responseRecord(raw.protection);
    if (!record || typeof record.ok !== 'boolean') return undefined;
    if (record.error !== undefined && typeof record.error !== 'string') return undefined;
    return record.error === undefined ? { ok: record.ok } : { ok: record.ok, error: record.error };
  }
  if (raw.protectionOk !== undefined) {
    return typeof raw.protectionOk === 'boolean' ? { ok: raw.protectionOk } : undefined;
  }
  return null;
}

function parseInputElevation(raw: Record<string, unknown>): InputStatus['elevation'] | undefined {
  if (raw.elevation === undefined) return undefined;
  if (raw.elevation === null) return null;
  const record = responseRecord(raw.elevation);
  if (!record) return undefined;
  if (record.self !== undefined && typeof record.self !== 'boolean') return undefined;
  if (record.game !== undefined && record.game !== null && typeof record.game !== 'boolean') return undefined;
  return {
    ...(record.self !== undefined ? { self: record.self } : {}),
    ...(record.game !== undefined ? { game: record.game } : {}),
  };
}

function parseInputFlags(raw: Record<string, unknown>): ParsedInputField {
  const result: InputStatus = {};
  if (raw.armed !== undefined) {
    if (typeof raw.armed !== 'boolean') return INVALID_INPUT;
    result.armed = raw.armed;
  }
  for (const key of ['healthy', 'receiving', 'clickMode'] as const) {
    if (raw[key] === undefined) continue;
    if (typeof raw[key] !== 'boolean') return INVALID_INPUT;
    result[key] = raw[key];
  }
  return result;
}

function parseChordFields(raw: Record<string, unknown>): ParsedInputField {
  const result: InputStatus = {};
  const chord = raw.clickChord !== undefined ? raw.clickChord : raw.chord;
  if (chord !== undefined) {
    if (typeof chord !== 'string') return INVALID_INPUT;
    if (chord) result.clickChord = chord;
  }
  const mask = raw.clickChordMask !== undefined ? raw.clickChordMask : raw.chordMask;
  if (mask !== undefined) {
    if (typeof mask !== 'number' || !Number.isInteger(mask)) return INVALID_INPUT;
    result.clickChordMask = mask;
  }
  return result;
}

function parseStateAndModeFields(raw: Record<string, unknown>): ParsedInputField {
  const result: InputStatus = {};
  if (raw.state !== undefined) {
    if (typeof raw.state !== 'number' || !Number.isInteger(raw.state)) return INVALID_INPUT;
    result.state = raw.state;
  }
  if (raw.mode !== undefined) {
    if (raw.mode !== 'map' && raw.mode !== 'minimap') return INVALID_INPUT;
    result.mode = raw.mode;
  }
  return result;
}

function mergeInputField(status: InputStatus, parsed: ParsedInputField): boolean {
  if (parsed === INVALID_INPUT) return false;
  Object.assign(status, parsed);
  return true;
}

export function parseInputStatus(value: unknown): InputStatus | null {
  const raw = responseRecord(value);
  if (!raw) return null;
  const status: InputStatus = {};
  if (!mergeInputField(status, parseInputFlags(raw))) return null;
  if (!mergeInputField(status, parseChordFields(raw))) return null;
  if (!mergeInputField(status, parseStateAndModeFields(raw))) return null;
  const protection = parseInputProtection(raw);
  if (protection === undefined) return null;
  if (protection !== null) status.protection = protection;
  if (raw.elevation !== undefined) {
    const elevation = parseInputElevation(raw);
    if (elevation === undefined) return null;
    status.elevation = elevation;
  }
  return status;
}

export function parseInputStatusResponse(value: unknown): InputStatus | null {
  const record = responseRecord(value);
  return record ? parseInputStatus(record.input) : null;
}

export function resolveInitialShortcut(s: unknown): {
  input: InputStatus | null;
  shortcut: { toggle: string; quit: string; chord: string } | null;
} {
  const record = responseRecord(s);
  const sc = record ? responseRecord(record.shortcuts) : null;
  const input = record ? parseInputStatus(record.input) : null;
  const toggle = sc && typeof sc.toggle === 'string' ? sc.toggle : '';
  const quit = sc && typeof sc.quit === 'string' ? sc.quit : '';
  const chord = input?.clickChord ?? 'Shift';
  if (!toggle) return { input, shortcut: null };
  return { input, shortcut: { toggle, quit, chord } };
}
