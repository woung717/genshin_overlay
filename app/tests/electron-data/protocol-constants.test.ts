// Direct coverage for protocol constants split from protocol.ts.
import { describe, expect, it } from 'vitest';
import {
  ENGINE_COMMAND_TYPES,
  ENGINE_MESSAGE_TYPES,
  MAP_ICON_KINDS,
  MAP_ICON_MAX_PER_FRAME,
  MAP_ICON_MAX_PER_KIND,
  PROTOCOL_VERSION,
} from '../../electron/data/protocol/protocol-constants';

describe('protocol constants', () => {
  it('lists unique protocol message and command type names', () => {
    expect(PROTOCOL_VERSION).toBe(2);
    expect(new Set(ENGINE_MESSAGE_TYPES).size).toBe(ENGINE_MESSAGE_TYPES.length);
    expect(new Set(ENGINE_COMMAND_TYPES).size).toBe(ENGINE_COMMAND_TYPES.length);
    expect(ENGINE_MESSAGE_TYPES).toContain('engine.location');
    expect(ENGINE_COMMAND_TYPES).toContain('app.configure');
  });

  it('bounds validated map icons', () => {
    expect(MAP_ICON_KINDS.has('waypoint')).toBe(true);
    expect(MAP_ICON_KINDS.has('unknown')).toBe(false);
    expect(MAP_ICON_MAX_PER_KIND).toBeLessThan(MAP_ICON_MAX_PER_FRAME);
  });

  it('exports the split protocol type modules as importable modules', async () => {
    const [commands, game] = await Promise.all([
      import('../../electron/data/protocol/protocol-commands'),
      import('../../electron/data/protocol/protocol-game'),
    ]);
    expect(commands).toBeDefined();
    expect(game).toBeDefined();
  });
});
