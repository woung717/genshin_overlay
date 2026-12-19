import React from 'react';
import { ko } from '../i18n.ko';
import HelpTip from './HelpTip';
import {
  CHORD_ALT, CHORD_CTRL, CHORD_META, CHORD_SHIFT, clickChordLabel, shortcutDisplayLabel,
} from '../../electron/input/click-chord';
import type { InputStatus } from './model/shortcutsInputParsing';
import type { SavedShortcuts } from './model/shortcutsSectionState';
import { useShortcutsSection } from './hooks/useShortcutsSection';

const MODIFIER_CHOICES = [
  { bit: CHORD_CTRL, label: 'Ctrl' },
  { bit: CHORD_SHIFT, label: 'Shift' },
  { bit: CHORD_ALT, label: 'Alt' },
  { bit: CHORD_META, label: 'Meta' },
] as const;

function ShortcutDiagnostics({ inputStatus }: { inputStatus: InputStatus }): React.ReactElement {
  const protection = inputStatus.protection;
  const elevation = inputStatus.elevation;
  const helperLabel = inputStatus.healthy ? '정상' : '아직 준비 중';
  const receivingLabel = inputStatus.receiving ? '마커 위에서만 켜짐' : '게임으로 통과 중';
  const protectionLabel = protection?.ok ? (protection.error ? '일부만 실패 (클릭은 계속 돼요)' : '정상') : '실패';
  const modeLabel = inputStatus.mode === 'minimap' ? ko.settings.inputModeMinimap : ko.settings.inputModeMap;
  return (
    <>
      <details className="details">
        <summary>클릭이 안 될 때 확인하는 자세한 상태</summary>
        <div className="details-body">
          {ko.settings.inputDiagnostics}: {ko.settings.inputChord}={inputStatus.clickChord ?? '-'} · {ko.settings.inputState}={inputStatus.state ?? 0} · {ko.settings.inputMode}={modeLabel} · {ko.settings.inputHelper}={helperLabel} · {ko.settings.inputReceiving}={receivingLabel} · {ko.settings.inputProtection}={protectionLabel}
        </div>
      </details>
      {elevation?.game === true && elevation?.self === false && (
        <div className="notice notice-warn" style={{ marginTop: 8 }}>{ko.settings.elevationWarning}</div>
      )}
    </>
  );
}

function modifierChoiceLabel(bit: number, label: string, mac: boolean): string {
  if (bit !== CHORD_META) return label;
  return mac ? 'Cmd' : 'Win';
}

function isClickModeEnabled(status: InputStatus | null): boolean {
  if (!status) return false;
  return status.clickMode === true;
}

function protectionErrorOf(status: InputStatus | null): string | null {
  if (!status || !status.protection || !status.protection.error) return null;
  return status.protection.error;
}

function ClickModeControl({ inputStatus, onToggleClickMode }: {
  inputStatus: InputStatus | null;
  onToggleClickMode: () => Promise<void>;
}): React.ReactElement {
  const enabled = isClickModeEnabled(inputStatus);
  return (
    <div className="row-between clickmode-row">
      <div className="row">
        <span className="field-label">{ko.settings.clickMode}</span>
        <span className={`pill ${enabled ? 'pill-ok' : 'pill-muted'}`}>{enabled ? '켜짐' : '꺼짐'}</span>
        <HelpTip text={ko.settings.clickModeNote} />
      </div>
      <button type="button" onClick={() => void onToggleClickMode()} className={`btn btn-sm ${enabled ? 'btn-primary' : 'btn-secondary'}`}>
        {enabled ? '끄기' : '켜기'}
      </button>
    </div>
  );
}

function ShortcutStatusFooter({ message, failed, saved, inputStatus, platform }: {
  message: string;
  failed: boolean;
  saved: SavedShortcuts | null;
  inputStatus: InputStatus | null;
  platform: NodeJS.Platform;
}): React.ReactElement {
  const protectionError = protectionErrorOf(inputStatus);
  const hasStatus = Boolean(message || failed || saved || inputStatus || protectionError);
  if (!hasStatus) return <></>;
  return (
    <div className="shortcut-status">
      {message && <span className={`status-line${failed ? ' status-error' : ' status-ok'}`} style={{ marginTop: 0 }}>{message}</span>}
      {saved && <span className="micro">지금 적용된 키: {shortcutDisplayLabel(saved.toggle, platform)} / {shortcutDisplayLabel(saved.quit, platform)} / 마커 클릭 {saved.clickChord}</span>}
      {inputStatus && <ShortcutDiagnostics inputStatus={inputStatus} />}
      {protectionError && <span className="status-line status-error" style={{ marginTop: 0 }}>{protectionError}</span>}
    </div>
  );
}

export default function ShortcutsSection(): React.ReactElement {
  const { ui, mac, platform, setToggle, setQuit, toggleBit, apply, toggleClickMode } = useShortcutsSection();
  const { saved, toggle, quit, mask, message, failed, inputStatus } = ui;

  return (
    <div className="card shortcuts-card">
            <h3 className="card-title" style={{ marginBottom: 12 }}>키 설정<HelpTip text="마커 클릭 키와 전역 단축키를 정해요." /></h3>
      <div className="stack-md">
        <div className="form-grid">
          <label className="field-row">
            <span>{ko.settings.shortcutToggle}</span>
            <input className="input shortcut-input" value={shortcutDisplayLabel(toggle, platform)} onChange={(e) => setToggle(e.target.value)} placeholder={shortcutDisplayLabel('CommandOrControl+Alt+O', platform)} />
          </label>
          <label className="field-row">
            <span>{ko.settings.shortcutQuit}</span>
            <input className="input shortcut-input" value={shortcutDisplayLabel(quit, platform)} onChange={(e) => setQuit(e.target.value)} placeholder={shortcutDisplayLabel('CommandOrControl+Alt+Shift+O', platform)} />
          </label>
        </div>

        <div className="divider" style={{ margin: '2px 0' }} />

        <div className="stack-sm">
          <div className="row">
            <span className="field-label">{ko.settings.clickChord}</span>
            <HelpTip text={ko.settings.clickChordNote} />
          </div>
          <div className="row row-wrap">
            {MODIFIER_CHOICES.map((choice) => {
              const checked = (mask & choice.bit) !== 0;
              return (
                <label key={choice.bit} className={`chip-check${checked ? ' is-checked' : ''}`}>
                  <input
                    type="checkbox"
                    checked={checked}
                    onChange={(e) => toggleBit(choice.bit, e.target.checked)}
                  />
                  {modifierChoiceLabel(choice.bit, choice.label, mac)}
                </label>
              );
            })}
            <span className="chord-preview">선택: <b>{clickChordLabel(mask, platform)}</b></span>
            <button type="button" className="btn btn-primary btn-sm" onClick={() => void apply(toggle, quit, mask)}>{ko.settings.shortcutApply}</button>
          </div>
        </div>

        <div className="divider" style={{ margin: '2px 0' }} />

        <ClickModeControl inputStatus={inputStatus} onToggleClickMode={toggleClickMode} />
        <ShortcutStatusFooter message={message} failed={failed} saved={saved} inputStatus={inputStatus} platform={platform} />
      </div>
    </div>
  );
}
