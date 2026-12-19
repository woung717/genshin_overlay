import React, { useState } from 'react';
import { bridge } from '../bridge';
import { useApp } from '../store';
import { responseFailure } from './model/controlActions';
import HelpTip from './HelpTip';

export default function ProfilesSection(): React.ReactElement {
  const profile = useApp((s) => s.profile);
  const profiles = useApp((s) => s.profiles);
  const [name, setName] = useState('');
  const [message, setMessage] = useState('');
  const [failed, setFailed] = useState(false);

  const run = async (channel: string, payload?: unknown): Promise<void> => {
    setFailed(false);
    try {
      const r = await bridge.invoke<{ ok?: boolean; error?: string; reason?: string }>(channel, payload);
      const failure = responseFailure(r, '실패', true);
      setFailed(Boolean(failure));
      setMessage(failure ?? '완료');
    } catch (error) {
      setFailed(true);
      setMessage('실패: ' + String(error));
    }
  };

  return (
    <section className="card">
          <h2 className="card-title">프로필<HelpTip text="기록을 프로필로 나눠 관리해요." /></h2>
      <div className="stack-md">
        <label className="field">
          <span className="field-label">지금 쓰는 기록</span>
          <select
            className="select"
            aria-label="지금 쓸 기록"
            value={profile?.id ?? ''}
            onChange={(e) => void run('profiles:switch', { id: e.target.value })}
          >
            {profiles.map((p) => (
              <option key={p.id} value={p.id}>{p.name} ({p.kind === 'local' ? '이 컴퓨터에만 저장' : 'HoYoLAB과 연결됨'})</option>
            ))}
          </select>
        </label>

        <div>
          <label className="field">
            <span className="field-label">이름</span>
            <input
              className="input"
              aria-label="새 기록 이름"
              placeholder="새 기록 이름"
              maxLength={80}
              value={name}
              onChange={(e) => setName(e.target.value)}
            />
          </label>
          <div className="action-bar">
            <button type="button" className="btn btn-primary btn-sm" disabled={!name.trim()} onClick={() => void run('profiles:create', { name })}>새 기록 만들기</button>
            <button type="button" className="btn btn-secondary btn-sm" disabled={!profile || !name.trim()} onClick={() => void run('profiles:rename', { name })}>이름 바꾸기</button>
            <button type="button" className="btn btn-ghost btn-sm" onClick={() => void run('undo')}>마지막 변경 되돌리기</button>
          </div>
        </div>

        <span role={failed ? 'alert' : 'status'} className={`status-line${failed ? ' status-error' : ' status-ok'}`} style={{ marginTop: 0 }}>{message}</span>
      </div>
    </section>
  );
}
