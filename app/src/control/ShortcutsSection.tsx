import React, { useEffect, useRef, useState } from 'react';
import { ko } from '../i18n.ko';
import HelpTip from './HelpTip';
import {
  CHORD_ALT, CHORD_CTRL, CHORD_META, CHORD_SHIFT, shortcutDisplayLabel,
} from '../../electron/input/click-chord';
import { acceleratorFromKeyInput, shortcutModifierLabel } from './model/shortcutCapture';
import type { InputStatus } from './model/shortcutsInputParsing';
import { useShortcutsSection } from './hooks/useShortcutsSection';

const MODIFIER_CHOICES = [
  { bit: CHORD_CTRL, label: 'Ctrl' },
  { bit: CHORD_SHIFT, label: 'Shift' },
  { bit: CHORD_ALT, label: 'Alt' },
  { bit: CHORD_META, label: 'Meta' },
] as const;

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
        <HelpTip text={ko.settings.clickModeNote} />
      </div>
      <button
        type="button"
        role="switch"
        aria-checked={enabled}
        aria-label={ko.settings.clickMode}
        className="switch"
        onClick={() => void onToggleClickMode()}
      >
        <span className="switch-track"><span className="switch-thumb" /></span>
      </button>
    </div>
  );
}

function ShortcutStatusFooter({ message, failed, inputStatus }: {
  message: string;
  failed: boolean;
  inputStatus: InputStatus | null;
}): React.ReactElement {
  const protectionError = protectionErrorOf(inputStatus);
  const elevationWarning = inputStatus?.elevation?.game === true && inputStatus?.elevation?.self === false;
  const hasStatus = Boolean(message || failed || elevationWarning || protectionError);
  if (!hasStatus) return <></>;
  return (
    <div className="shortcut-status">
      {message && <span className={`status-line${failed ? ' status-error' : ' status-ok'}`} style={{ marginTop: 0 }}>{message}</span>}
      {elevationWarning && (
        <div className="notice notice-warn" style={{ marginTop: 8 }}>{ko.settings.elevationWarning}</div>
      )}
      {protectionError && <span className="status-line status-error" style={{ marginTop: 0 }}>{protectionError}</span>}
    </div>
  );
}

export default function ShortcutsSection(): React.ReactElement {
  const { ui, mac, platform, toggleBit, apply, toggleClickMode, setCaptureMode } = useShortcutsSection();
  const { toggle, quit, mask, message, failed, inputStatus } = ui;
  const [shortcutModal, setShortcutModal] = useState<{ target: 'toggle' | 'quit'; captured: string; live: string; error: string } | null>(null);
  const shortcutModalRef = useRef(shortcutModal);
  shortcutModalRef.current = shortcutModal;
  const captureInputRef = useRef<HTMLInputElement | null>(null);

  const openShortcutModal = (target: 'toggle' | 'quit'): void => {
    setShortcutModal({ target, captured: '', live: '', error: '' });
    void setCaptureMode(true);
  };

  const closeShortcutModal = (): void => {
    setShortcutModal(null);
    void setCaptureMode(false);
  };

  const saveShortcutModal = async (): Promise<void> => {
    const modal = shortcutModalRef.current;
    if (!modal?.captured) return;
    const ok = modal.target === 'toggle'
      ? await apply(modal.captured, quit, mask)
      : await apply(toggle, modal.captured, mask);
    if (ok) setShortcutModal(null);
    else void setCaptureMode(true);
  };

  const modalOpen = shortcutModal !== null;
  useEffect(() => {
    if (!modalOpen) return;
    captureInputRef.current?.focus();
    const onKeyDown = (event: KeyboardEvent): void => {
      const modal = shortcutModalRef.current;
      if (!modal) return;
      if (event.key === 'Escape') {
        event.preventDefault();
        closeShortcutModal();
        return;
      }
      if (event.key === 'Enter' && !event.ctrlKey && !event.altKey && !event.shiftKey && !event.metaKey) {
        event.preventDefault();
        if (modal.captured) void saveShortcutModal();
        return;
      }
      event.preventDefault();
      if (event.repeat) return;
      const result = acceleratorFromKeyInput({
        key: event.key,
        code: event.code,
        ctrlKey: event.ctrlKey,
        altKey: event.altKey,
        shiftKey: event.shiftKey,
        metaKey: event.metaKey,
      }, platform);
      if (!result.ok) {
        const modifiers = shortcutModifierLabel(event, platform);
        if (result.reason === null) {
          setShortcutModal((current) => current ? { ...current, live: modifiers, error: '' } : current);
          return;
        }
        const keyPreview = event.key.length === 1 ? event.key.toUpperCase() : event.key;
        setShortcutModal((current) => current ? {
          ...current,
          live: modifiers ? `${modifiers}+${keyPreview}` : keyPreview,
          error: result.reason ?? '',
        } : current);
        return;
      }
      setShortcutModal((current) => current ? { ...current, captured: result.accelerator, live: result.accelerator, error: '' } : current);
    };
    const onKeyUp = (event: KeyboardEvent): void => {
      event.preventDefault();
      const live = shortcutModifierLabel(event, platform);
      setShortcutModal((current) => current ? { ...current, live } : current);
    };
    window.addEventListener('keydown', onKeyDown, true);
    window.addEventListener('keyup', onKeyUp, true);
    return () => {
      window.removeEventListener('keydown', onKeyDown, true);
      window.removeEventListener('keyup', onKeyUp, true);
    };
  }, [modalOpen, platform]);

  useEffect(() => () => { void setCaptureMode(false); }, []);

  return (
    <div className="card shortcuts-card">
      <div className="stack-md">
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
                    onChange={(e) => {
                      const nextMask = e.target.checked ? mask | choice.bit : mask & ~choice.bit;
                      toggleBit(choice.bit, e.target.checked);
                      void apply(toggle, quit, nextMask);
                    }}
                  />
                  {modifierChoiceLabel(choice.bit, choice.label, mac)}
                </label>
              );
            })}
          </div>
        </div>

        <div className="divider" style={{ margin: '2px 0' }} />

        <div className="form-grid">
          <div className="field-row">
            <span>{ko.settings.shortcutToggle}</span>
            <input
              className="input shortcut-input"
              readOnly
              aria-label={ko.settings.shortcutToggle}
              value={shortcutDisplayLabel(toggle, platform)}
              placeholder={shortcutDisplayLabel('CommandOrControl+Alt+O', platform)}
              onClick={() => openShortcutModal('toggle')}
              onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); openShortcutModal('toggle'); } }}
            />
          </div>
          <div className="field-row">
            <span>{ko.settings.shortcutQuit}</span>
            <input
              className="input shortcut-input"
              readOnly
              aria-label={ko.settings.shortcutQuit}
              value={shortcutDisplayLabel(quit, platform)}
              placeholder={shortcutDisplayLabel('CommandOrControl+Alt+Shift+O', platform)}
              onClick={() => openShortcutModal('quit')}
              onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); openShortcutModal('quit'); } }}
            />
          </div>
        </div>

        <div className="divider" style={{ margin: '2px 0' }} />

        <ClickModeControl inputStatus={inputStatus} onToggleClickMode={toggleClickMode} />
        <ShortcutStatusFooter message={message} failed={failed} inputStatus={inputStatus} />
      </div>

      {shortcutModal && (
        <div
          className="modal-backdrop"
          onMouseDown={(e) => { if (e.target === e.currentTarget) closeShortcutModal(); }}
        >
          <div className="modal" role="dialog" aria-modal="true" aria-labelledby="shortcut-modal-title">
            <h3 id="shortcut-modal-title" className="modal-title">
              {shortcutModal.target === 'toggle' ? ko.settings.shortcutToggle : ko.settings.shortcutQuit}
            </h3>
            <p className="micro" style={{ margin: '0 0 10px' }}>
              설정할 단축키를 눌러야 합니다. 현재: {shortcutDisplayLabel(shortcutModal.target === 'toggle' ? toggle : quit, platform) || '-'}
            </p>
            <input
              ref={captureInputRef}
              className="input shortcut-capture-input"
              aria-label="단축키 입력"
              readOnly
              value={shortcutDisplayLabel(shortcutModal.live || shortcutModal.captured, platform)}
              placeholder="단축키를 눌러야 합니다"
            />
            {shortcutModal.error && <span role="alert" className="status-line status-error" style={{ marginTop: 8 }}>{shortcutModal.error}</span>}
            {failed && message && <span role="alert" className="status-line status-error" style={{ marginTop: 8 }}>{message}</span>}
            <div className="modal-actions">
              <button type="button" className="btn btn-ghost btn-sm" onClick={closeShortcutModal}>취소</button>
              <button type="button" className="btn btn-primary btn-sm" disabled={!shortcutModal.captured} onClick={() => void saveShortcutModal()}>저장</button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
