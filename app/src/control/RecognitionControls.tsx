import React, { useEffect, useState } from 'react';
import { bridge } from '../bridge';
import HelpTip from './HelpTip';
import { useSectionStatus, type SectionStatusAction } from './hooks/useSectionStatus';
import { interpretRecognitionLayerResponse } from './model/recognitionActions';
import { responseEnvelopeFailure, responseRecord } from './model/controlActions';

interface RecognitionCatalog {
  maps: Array<{ id: number; name: string }>;
  floors: Array<{ id: number; group_id: number; name: string }>;
}

const EMPTY_CATALOG: RecognitionCatalog = { maps: [], floors: [] };

function parseCatalogMaps(value: unknown): RecognitionCatalog['maps'] | null {
  if (!Array.isArray(value)) return null;
  const maps: RecognitionCatalog['maps'] = [];
  for (const row of value) {
    const record = responseRecord(row);
    if (!record || typeof record.id !== 'number' || typeof record.name !== 'string') return null;
    maps.push({ id: record.id, name: record.name });
  }
  return maps;
}

function parseCatalogFloors(value: unknown): RecognitionCatalog['floors'] | null {
  if (!Array.isArray(value)) return null;
  const floors: RecognitionCatalog['floors'] = [];
  for (const row of value) {
    const record = responseRecord(row);
    if (!record || typeof record.id !== 'number' || typeof record.group_id !== 'number' || typeof record.name !== 'string') return null;
    floors.push({ id: record.id, group_id: record.group_id, name: record.name });
  }
  return floors;
}

async function fetchRecognitionCatalog(): Promise<RecognitionCatalog> {
  const result = await bridge.invoke<unknown>('recognition:catalog');
  const failure = responseEnvelopeFailure(result, '인식 가능한 지도 목록을 불러오지 못했습니다.');
  if (failure) throw new Error(failure);
  const record = responseRecord(result);
  const maps = parseCatalogMaps(record?.maps);
  const floors = parseCatalogFloors(record?.floors);
  if (!maps || !floors) throw new Error('인식 가능한 지도 목록 응답 형식 오류');
  return { maps, floors };
}

async function loadRecognitionCatalog(
  setCatalog: React.Dispatch<React.SetStateAction<RecognitionCatalog>>,
  dispatch: React.Dispatch<SectionStatusAction>,
): Promise<void> {
  try {
    setCatalog(await fetchRecognitionCatalog());
  } catch (error) {
    dispatch({ type: 'fail', message: '인식 가능한 지도 목록을 불러오지 못했습니다: ' + String(error) });
  }
}

export default function RecognitionControls(): React.ReactElement {
  const [catalog, setCatalog] = useState<RecognitionCatalog>(EMPTY_CATALOG);
  const [mode, setMode] = useState<'auto' | 'surface' | 'floor'>('auto');
  const [mid, setMid] = useState('');
  const [fid, setFid] = useState('');
  const [status, dispatch] = useSectionStatus();
  const { message, busy: applying, failed } = status;

  const apply = async (): Promise<void> => {
    dispatch({ type: 'begin', message: '인식 설정 적용 중…' });
    try {
      const r = await bridge.invoke<{ ok?: boolean; error?: string; reason?: string }>('recognition:layer', { mode, map_id: mid ? Number(mid) : null, floor_id: fid ? Number(fid) : null });
      const outcome = interpretRecognitionLayerResponse(r);
      dispatch(outcome.failed
        ? { type: 'fail', message: outcome.message }
        : { type: 'success', message: outcome.message });
    } catch (e) {
      dispatch({ type: 'fail', message: '적용 실패: ' + String(e) });
    }
  };
  useEffect(() => { void loadRecognitionCatalog(setCatalog, dispatch); }, []);

  return (
    <section className="card">
      <div className="card-head">
        <div className="card-heading">
          <h2 className="card-title">지도가 잘못 인식될 때<HelpTip text="마커가 엉뚱한 층에 보이거나 보이지 않을 때 지도·층을 직접 선택합니다." /></h2>
        </div>
      </div>
      <div className="recognition-grid">
        <label className="field">
          <span className="field-label">지도</span>
          <select className="select" aria-label="지도 수동 선택" value={mid} onChange={(e) => setMid(e.target.value)}>
            <option value="">지도 자동</option>
            {catalog.maps.map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}
          </select>
        </label>
        <label className="field">
          <span className="field-label">층 방식</span>
          <select className="select" aria-label="층 수동 선택 방식" value={mode} onChange={(e) => setMode(e.target.value as typeof mode)}>
            <option value="auto">층도 자동</option>
            <option value="surface">지상으로 보기</option>
            <option value="floor">층을 직접 고르기</option>
          </select>
        </label>
        {mode === 'floor' && (
          <label className="field">
            <span className="field-label">층</span>
            <select className="select" aria-label="층 직접 선택" value={fid} onChange={(e) => setFid(e.target.value)}>
              <option value="">층 고르기</option>
              {catalog.floors.map((f) => <option key={f.id} value={f.id}>{f.name}</option>)}
            </select>
          </label>
        )}
        <button type="button" disabled={applying || (mode === 'floor' && !fid)} onClick={() => void apply()} className="btn btn-primary btn-sm recognition-apply">
          {applying ? '적용하는 중…' : '적용하기'}
        </button>
      </div>
      <p role="status" className={`status-line${failed ? ' status-error' : ' status-ok'}`}>{message}</p>
    </section>
  );
}
