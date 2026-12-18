import React, { useEffect, useState } from 'react';
import { bridge } from '../bridge';
import { actionButtonStyle, colors, sectionStyle } from './model/theme';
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
  const { message, busy: applying } = status;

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
  return <section style={{ ...sectionStyle, marginTop: 16, marginBottom: 0 }}>
    <h2 style={{ fontSize: 15 }}>지도가 잘못 인식될 때<HelpTip text="자동으로 인식이 안 되면 마커를 숨겨요. 잘못된 위치에 보이는 것보다 안 보이는 쪽이 낫기 때문이에요. 직접 골라도 그 층이 맞는지 확인한 뒤에 보여줘요." /></h2>
    <p style={{ fontSize: 12, color: colors.textMuted, marginTop: 0 }}>보통은 자동이 좋아요. 마커가 엉뚱한 층에 보이거나 안 보일 때만 여기서 직접 골라 주세요.</p>
    <select aria-label="지도 수동 선택" value={mid} onChange={e => setMid(e.target.value)}><option value="">지도 자동</option>{catalog.maps.map(m => <option key={m.id} value={m.id}>{m.name}</option>)}</select>
    <select aria-label="층 수동 선택 방식" value={mode} onChange={e => setMode(e.target.value as typeof mode)}><option value="auto">층도 자동</option><option value="surface">지상으로 보기</option><option value="floor">층을 직접 고르기</option></select>
    {mode === 'floor' && <select aria-label="층 직접 선택" value={fid} onChange={e => setFid(e.target.value)}><option value="">층 고르기</option>{catalog.floors.map(f => <option key={f.id} value={f.id}>{f.name}</option>)}</select>}
    <button disabled={applying || (mode === 'floor' && !fid)} onClick={() => void apply()} style={actionButtonStyle}>{applying ? '적용하는 중…' : '적용하기'}</button>
    <p role="status">{message}</p>
  </section>;
}
