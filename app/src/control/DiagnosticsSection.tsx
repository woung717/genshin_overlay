import React, { useState } from 'react';
import { bridge } from '../bridge';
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
      dispatch({ type: 'success', message: '클립보드에 복사했습니다.' });
    } catch (error) { dispatch({ type: 'fail', message: '복사 실패: ' + String(error) }); }
  };
  return (
    <div className="diagnostics">
      <div className="row row-wrap">
        <button type="button" disabled={loading} onClick={() => void load()} className="btn btn-secondary btn-sm">{loading ? '불러오는 중…' : '최근 로그 불러오기'}</button>
        <button type="button" onClick={() => void copy()} className="btn btn-ghost btn-sm">클립보드로 복사</button>
      </div>
      {note && <div className="status-line status-warn" style={{ marginTop: 6 }}>{note}</div>}
      <pre className="log-view">
        {lines ? (lines.length ? diagnosticsToText(lines) : '(로그 없음)') : '최근 로그 300줄을 여기에 표시합니다.'}
      </pre>
    </div>
  );
}
