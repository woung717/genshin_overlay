import React, { useState } from 'react';
import { bridge } from '../bridge';
import { useApp } from '../store';
import { actionButtonStyle, colors, sectionStyle, textInputStyle } from './model/theme';
import { responseFailure } from './model/controlActions';

export default function ProfilesSection(): React.ReactElement {
  const profile = useApp(s => s.profile);
  const profiles = useApp(s => s.profiles);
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
  return <section style={{ ...sectionStyle, fontSize: 12 }}>
    <select aria-label="지금 쓸 기록" value={profile?.id ?? ''} onChange={e => void run('profiles:switch', { id: e.target.value })}>
      {profiles.map(p => <option key={p.id} value={p.id}>{p.name} ({p.kind === 'local' ? '이 컴퓨터에만 저장' : 'HoYoLAB과 연결됨'})</option>)}
    </select>
    <input aria-label="새 기록 이름" placeholder="새 이름" maxLength={80} style={textInputStyle} value={name} onChange={e => setName(e.target.value)} />
    <button disabled={!name.trim()} onClick={() => void run('profiles:create', { name })} style={actionButtonStyle}>새 기록 만들기</button>
    <button disabled={!profile || !name.trim()} onClick={() => void run('profiles:rename', { name })} style={actionButtonStyle}>이름 바꾸기</button>
    <button onClick={() => void run('undo')} style={actionButtonStyle}>마지막 변경 되돌리기</button>
    <span role={failed ? 'alert' : 'status'} style={{ color: failed ? colors.danger : undefined }}>{message}</span>
  </section>;
}
