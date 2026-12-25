export function formatVersion(version: string, commit: { date: Date; hash: string } | null): string;
export const TAG_PREFIX: string;
export function releaseVersion(root: string, env: Readonly<Record<string, string | undefined>>): string;
export function appVersion(root: string, env?: Readonly<Record<string, string | undefined>>): string;
