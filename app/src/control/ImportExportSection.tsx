import React, { useState } from 'react';
import { bridge } from '../bridge';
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

  return (
    <section className="card">
      <div className="action-bar" style={{ marginTop: 0 }}>
        <button type="button" className="btn btn-primary btn-sm" onClick={() => void run('profiles:export_file')}>지금 기록 저장하기</button>
        <button type="button" className="btn btn-secondary btn-sm" onClick={() => void run('profiles:import_file')}>백업 파일 가져오기 (새 기록으로)</button>
        <button type="button" className="btn btn-ghost btn-sm" onClick={() => void run('profiles:backup')}>전체 기록 백업하기</button>
      </div>
      <span role={failed ? 'alert' : 'status'} className={`status-line${failed ? ' status-error' : ' status-ok'}`} style={{ display: 'block' }}>{message}</span>
    </section>
  );
}
