import React, { useState } from 'react';
import { bridge } from '../bridge';
import { colors, compactButtonStyle } from './model/theme';
import { useSectionStatus } from './hooks/useSectionStatus';
import { responseEnvelopeFailure, responseRecord } from './model/controlActions';

export interface DiagnosticRow { t: number; level: string; scope: string; message: string }

function formatLogTime(t: number): string {
  const d = new Date(t);
  const p = (n: number): string => String(n).padStart(2, '0');
  return `${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}

export function diagnosticsToText(rows: DiagnosticRow[]): string {
  return rows.map((r) => `${formatLogTime(r.t)} ${r.level} ${r.scope} ${r.message}`).join('\n');
}

function parseDiagnosticRows(value: unknown): DiagnosticRow[] | null {
  if (!Array.isArray(value)) return null;
  const rows: DiagnosticRow[] = [];
  for (const row of value) {
    const record = responseRecord(row);
    if (!record || typeof record.t !== 'number' || typeof record.level !== 'string'
        || typeof record.scope !== 'string' || typeof record.message !== 'string') return null;
    rows.push({ t: record.t, level: record.level, scope: record.scope, message: record.message });
  }
  return rows;
}

async function fetchDiagnosticRows(): Promise<DiagnosticRow[]> {
  const result = await bridge.invoke<unknown>('logs:recent', { limit: 300 });
  const failure = responseEnvelopeFailure(result, '로그를 불러오지 못했습니다.');
  if (failure) throw new Error(failure);
  const rows = parseDiagnosticRows(responseRecord(result)?.rows);
  if (!rows) throw new Error('로그 응답 형식 오류');
  return rows;
}

/** 문제 보고용 로그 뷰어. 마지막 300줄을 앱 로그에서 그대로 보여 주고 클립보드로 복사한다. */
export default function DiagnosticsSection(): React.ReactElement {
  const [lines, setLines] = useState<DiagnosticRow[] | null>(null);
  const [status, dispatch] = useSectionStatus();
  const { busy: loading, message: note } = status;

  const load = async (): Promise<void> => {
    dispatch({ type: 'begin' });
    try { setLines(await fetchDiagnosticRows()); dispatch({ type: 'success', message: '' }); }
    catch (error) { dispatch({ type: 'fail', message: '로그를 불러오지 못했습니다: ' + String(error) }); }
  };
  const copy = async (): Promise<void> => {
    try {
      const rows = lines ?? await fetchDiagnosticRows();
      if (!rows.length) { dispatch({ type: 'fail', message: '로그가 비어 있습니다.' }); return; }
      await navigator.clipboard.writeText(diagnosticsToText(rows));
      setLines(rows);
      dispatch({ type: 'success', message: '클립보드에 복사했습니다. 그대로 붙여넣어 보내 주세요.' });
    } catch (error) { dispatch({ type: 'fail', message: '복사 실패: ' + String(error) }); }
  };
  return <div style={{ marginTop: 6 }}>
    <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
      <button disabled={loading} onClick={() => void load()} style={compactButtonStyle}>{loading ? '불러오는 중…' : '최근 로그 불러오기'}</button>
      <button onClick={() => void copy()} style={compactButtonStyle}>클립보드로 복사</button>
    </div>
    {note && <div style={{ marginTop: 4, color: colors.warningText }}>{note}</div>}
    <pre style={{ marginTop: 6, marginBottom: 0, maxHeight: 180, overflow: 'auto', fontSize: 11, lineHeight: 1.5, whiteSpace: 'pre-wrap', wordBreak: 'break-all', color: colors.textSecondary, background: colors.surfaceLog, padding: '6px 8px', borderRadius: 6 }}>
      {lines ? (lines.length ? diagnosticsToText(lines) : '(로그 없음)') : '버튼을 누르면 최근 300줄이 표시됩니다.'}
    </pre>
  </div>;
}
