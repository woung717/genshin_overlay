import React from 'react';
import { ko } from '../i18n.ko';
import HelpTip from './HelpTip';
import { colors, compactButtonStyle, compactToggleButtonStyle, textInputStyle } from './model/theme';
import {
  CHORD_ALT, CHORD_CTRL, CHORD_META, CHORD_SHIFT, clickChordLabel,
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
      <details style={{ color: colors.textMuted }}>
        <summary style={{ cursor: 'pointer' }}>클릭이 안 될 때 확인하는 자세한 상태</summary>
        <span>
          {ko.settings.inputDiagnostics}: {ko.settings.inputChord}={inputStatus.clickChord ?? '-'} · {ko.settings.inputState}={inputStatus.state ?? 0} · {ko.settings.inputMode}={modeLabel} · {ko.settings.inputHelper}={helperLabel} · {ko.settings.inputReceiving}={receivingLabel} · {ko.settings.inputProtection}={protectionLabel}
        </span>
      </details>
      {elevation?.game === true && elevation?.self === false && (
        <span style={{ color: colors.warning }}>{ko.settings.elevationWarning}</span>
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
  const style = enabled ? compactToggleButtonStyle : compactButtonStyle;
  const label = enabled
    ? `${ko.settings.clickMode}: 켜짐 — ${ko.settings.clickModeOff}`
    : `${ko.settings.clickMode}: 꺼짐 — ${ko.settings.clickModeOn}`;
  return (
    <div style={{ display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap' }}>
      <button onClick={() => void onToggleClickMode()} style={style}>{label}</button>
      <HelpTip text={ko.settings.clickModeNote} />
    </div>
  );
}

function ShortcutStatusFooter({ message, failed, saved, inputStatus }: {
  message: string;
  failed: boolean;
  saved: SavedShortcuts | null;
  inputStatus: InputStatus | null;
}): React.ReactElement {
  const protectionError = protectionErrorOf(inputStatus);
  const messageColor = failed ? colors.danger : colors.brandDark;
  return (
    <>
      {message && <span style={{ color: messageColor }}>{message}</span>}
      {saved && <span style={{ color: colors.textMuted }}>(지금 적용된 키: {saved.toggle} / {saved.quit} / 마커 클릭 {saved.clickChord})</span>}
      {inputStatus && <ShortcutDiagnostics inputStatus={inputStatus} />}
      {protectionError && <span style={{ color: colors.danger }}>{protectionError}</span>}
    </>
  );
}

const chordInputStyle: React.CSSProperties = { ...textInputStyle, width: 220 };

export default function ShortcutsSection(): React.ReactElement {
  const { ui, mac, platform, setToggle, setQuit, toggleBit, apply, toggleClickMode } = useShortcutsSection();
  const { saved, toggle, quit, mask, message, failed, inputStatus } = ui;

  return (
    <div style={{ fontSize: 12, display: 'flex', flexDirection: 'column', gap: 8, marginBottom: 20, padding: 18, border: `1px solid ${colors.border}`, borderRadius: 12, background: colors.surface }}>
      <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
        <span>{ko.settings.shortcutToggle}</span>
        <input value={toggle} onChange={(e) => setToggle(e.target.value)} placeholder="CommandOrControl+Alt+O" style={chordInputStyle} />
        <span>{ko.settings.shortcutQuit}</span>
        <input value={quit} onChange={(e) => setQuit(e.target.value)} placeholder="CommandOrControl+Alt+Shift+O" style={chordInputStyle} />
      </div>
      <div style={{ display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap' }}>
        <span>{ko.settings.clickChord}</span><HelpTip text={ko.settings.clickChordNote} />
        {MODIFIER_CHOICES.map((choice) => (
          <label key={choice.bit} style={{ display: 'flex', gap: 4, alignItems: 'center' }}>
            <input
              type="checkbox"
              checked={(mask & choice.bit) !== 0}
              onChange={(e) => toggleBit(choice.bit, e.target.checked)}
            />
            {modifierChoiceLabel(choice.bit, choice.label, mac)}
          </label>
        ))}
        <span style={{ color: colors.textMuted }}>선택: {clickChordLabel(mask, platform)}</span>
        <button onClick={() => void apply(toggle, quit, mask)} style={compactButtonStyle}>{ko.settings.shortcutApply}</button>
      </div>
      <ClickModeControl inputStatus={inputStatus} onToggleClickMode={toggleClickMode} />
      <ShortcutStatusFooter message={message} failed={failed} saved={saved} inputStatus={inputStatus} />
    </div>
  );
}
