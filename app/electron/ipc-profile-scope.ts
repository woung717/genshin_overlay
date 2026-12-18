// 프로필 범위 IPC 채널 판정(프리로드 epoch 래핑과 메인 펜스 공용).
const PROFILE_SCOPED_PREFIXES = ['profiles:', 'filters:', 'panel:', 'collected:', 'favorites:', 'import:', 'export:'] as const;

export const PROFILE_SCOPED_CHANNELS = [
  'markers:input',
  'undo',
  'sync:connect',
  'sync:refresh',
  'sync:diff',
  'sync:apply_remote',
  'sync:push_all',
  'sync:flush',
  'sync:filters_pull',
  'sync:filters_push',
] as const;

const PROFILE_SCOPED_CHANNEL_SET: ReadonlySet<string> = new Set(PROFILE_SCOPED_CHANNELS);

export function isProfileScopedChannel(channel: string): boolean {
  return PROFILE_SCOPED_CHANNEL_SET.has(channel)
    || PROFILE_SCOPED_PREFIXES.some((prefix) => channel.startsWith(prefix));
}
