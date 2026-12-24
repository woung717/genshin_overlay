import React, { useState } from 'react';
import { bridge } from '../bridge';
import { useApp } from '../store';
import { responseFailure } from './model/controlActions';
import HelpTip from './HelpTip';
import { Icon } from '../ui/Icon';

interface ProfileActionResult {
  ok?: boolean;
  error?: string;
  reason?: string;
  profile_id?: string;
}

interface RenameDraft {
  id: string;
  name: string;
}

export default function ProfilesSection(): React.ReactElement {
  const profile = useApp((s) => s.profile);
  const profiles = useApp((s) => s.profiles);
  const [name, setName] = useState('');
  const [message, setMessage] = useState('');
  const [failed, setFailed] = useState(false);
  const [renameDraft, setRenameDraft] = useState<RenameDraft | null>(null);

  const run = async (channel: string, payload?: unknown, successMessage = '완료'): Promise<boolean> => {
    setFailed(false);
    try {
      const r = await bridge.invoke<ProfileActionResult>(channel, payload);
      const failure = responseFailure(r, '실패', true);
      setFailed(Boolean(failure));
      if (failure) {
        setMessage(failure);
        return false;
      }
      setMessage(channel === 'profiles:import_file' && r?.profile_id
        ? '새 프로필로 불러왔습니다. 목록에서 선택을 눌러야 합니다.'
        : successMessage);
      return true;
    } catch (error) {
      setFailed(true);
      setMessage('실패: ' + String(error));
      return false;
    }
  };

  const submitRename = async (): Promise<void> => {
    if (!renameDraft) return;
    const nextName = renameDraft.name.trim();
    if (!nextName) return;
    const ok = await run('profiles:rename', { id: renameDraft.id, name: nextName }, '프로필 이름을 바꿨습니다.');
    if (ok) setRenameDraft(null);
  };

  return (
    <section className="card">
      <h2 className="card-title">프로필 관리<HelpTip text="수집 기록과 설정을 프로필로 나눠 저장하고 불러옵니다." /></h2>
      <div className="profile-list" role="list" aria-label="프로필 관리">
        {profiles.map((p) => {
          const active = p.id === profile?.id;
          return (
            <div
              key={p.id}
              role="listitem"
              data-profile-id={p.id}
              data-profile-active={active ? '1' : undefined}
              className={`profile-row${active ? ' is-active' : ''}`}
            >
              <div className="profile-copy">
                <div className="profile-name-row">
                  <span className="profile-name">{p.name}</span>
                  <button
                    type="button"
                    className="profile-rename-btn"
                    aria-label={`${p.name} 이름 바꾸기`}
                    title="이름 바꾸기"
                    onClick={() => setRenameDraft({ id: p.id, name: p.name })}
                  >
                    <Icon name="pencil" size={13} />
                  </button>
                </div>
                <span className="profile-meta">{p.kind === 'local' ? '이 컴퓨터에만 저장' : 'HoYoLAB과 연결됨'}</span>
              </div>
              {active && <span className="pill pill-ok">사용 중</span>}
              {!active && (
                <button
                  type="button"
                  className="btn btn-primary btn-sm"
                  onClick={() => void run('profiles:switch', { id: p.id }, '프로필을 불러왔습니다.')}
                >
                  선택
                </button>
              )}
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                onClick={() => void run('profiles:export_file', { id: p.id }, '프로필을 파일로 저장했습니다.')}
              >
                내보내기
              </button>
              {!active && (
                <button
                  type="button"
                  className="btn btn-danger btn-sm"
                  onClick={() => {
                    if (!window.confirm(`${p.name} 프로필을 삭제합니다.\n수집 기록과 설정이 모두 삭제되며 되돌릴 수 없습니다.`)) return;
                    void run('profiles:delete', { id: p.id }, '프로필을 삭제했습니다.');
                  }}
                >
                  삭제
                </button>
              )}
            </div>
          );
        })}
        {profiles.length === 0 && <div className="empty">저장된 프로필이 없습니다.</div>}
      </div>

      <div className="action-bar">
        <button
          type="button"
          className="btn btn-secondary btn-sm"
          onClick={() => void run('profiles:import_file', undefined, '파일에서 프로필을 불러왔습니다.')}
        >
          파일에서 불러오기
        </button>
        <button
          type="button"
          className="btn btn-ghost btn-sm"
          onClick={() => void run('profiles:backup', undefined, '전체 기록을 백업했습니다.')}
        >
          전체 백업
        </button>
      </div>

      <div className="divider" />

      <div className="stack-md">
        <label className="field">
          <span className="field-label">프로필 만들기</span>
          <input
            className="input"
            aria-label="프로필 만들기"
            placeholder="새 프로필 이름"
            maxLength={80}
            value={name}
            onChange={(e) => setName(e.target.value)}
          />
        </label>
        <div className="action-bar" style={{ marginTop: 0 }}>
          <button
            type="button"
            className="btn btn-primary btn-sm"
            disabled={!name.trim()}
            onClick={() => void run('profiles:create', { name }, '새 프로필을 만들었습니다.')}
          >
            프로필 생성
          </button>
        </div>
        <span role={failed ? 'alert' : 'status'} className={`status-line${failed ? ' status-error' : ' status-ok'}`} style={{ marginTop: 0 }}>{message}</span>
      </div>

      {renameDraft && (
        <div
          className="modal-backdrop"
          onMouseDown={(e) => { if (e.target === e.currentTarget) setRenameDraft(null); }}
        >
          <div className="modal" role="dialog" aria-modal="true" aria-labelledby="profile-rename-title">
            <h3 id="profile-rename-title" className="modal-title">새 프로필 이름</h3>
            <input
              className="input"
              aria-label="새 프로필 이름"
              placeholder="새 프로필 이름"
              maxLength={80}
              autoFocus
              value={renameDraft.name}
              onChange={(e) => setRenameDraft({ ...renameDraft, name: e.target.value })}
              onKeyDown={(e) => {
                if (e.key === 'Escape') setRenameDraft(null);
                if (e.key === 'Enter') void submitRename();
              }}
            />
            <div className="modal-actions">
              <button type="button" className="btn btn-ghost btn-sm" onClick={() => setRenameDraft(null)}>
                취소
              </button>
              <button
                type="button"
                className="btn btn-primary btn-sm"
                disabled={!renameDraft.name.trim()}
                onClick={() => void submitRename()}
              >
                저장
              </button>
            </div>
          </div>
        </div>
      )}
    </section>
  );
}
