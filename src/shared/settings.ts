/** Разделы окна «Настройки» в порядке списка. */
export const SETTINGS_SECTIONS = ['general', 'env', 'cyborg', 'telegram', 'hosts'] as const;
export type SettingsSection = (typeof SETTINGS_SECTIONS)[number];
