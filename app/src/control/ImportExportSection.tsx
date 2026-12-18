import React, { useState } from 'react';
import { bridge } from '../bridge';
import { actionButtonStyle, colors, sectionStyle } from './model/theme';
import { responseFailure } from './model/controlActions';

export default function ImportExportSection(): React.ReactElement {
  const [message, setMessage] = useState('');
  const [failed, setFailed] = useState(false);
  const run = async (channel: string): Promise<void> => {
    setFailed(false);
    try {
      const r = await bridge.invoke<{ ok?: boolean; error?: string; reason?: string; profile_id?: string }>(channel);
      const failure = responseFailure(r, '실패', true);
      setFailed(Boolean(failure));
      setMessage(failure ?? (r?.profile_id ? '새 기록으로 가져왔어요. 위 목록에서 골라 주세요.' : '저장했어요.'));
    } catch (error) {
      setFailed(true);
      setMessage('실패: ' + String(error));
    }
  };
  return <section style={{ ...sectionStyle, fontSize: 12 }}>
    <button onClick={() => void run('profiles:import_file')} style={actionButtonStyle}>백업 파일 가져오기 (새 기록으로)</button>
    <button onClick={() => void run('profiles:export_file')} style={actionButtonStyle}>지금 기록 저장하기</button>
    <button onClick={() => void run('profiles:backup')} style={actionButtonStyle}>전체 기록 백업하기</button>
    <p>저장한 파일에는 수집·즐겨찾기·보이는 마커 종류가 들어 있어요. 가져와도 지금 기록은 그대로 남아요.</p>
    <span role={failed ? 'alert' : 'status'} style={{ color: failed ? colors.danger : undefined }}>{message}</span>
  </section>;
}
