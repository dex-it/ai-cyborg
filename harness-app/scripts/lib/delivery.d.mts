export interface AppConfig {
  readonly bundle: string;
  readonly extra?: Readonly<Record<string, readonly string[]>>;
}
export function readJson(file: string): AppConfig;
export function extraPlugins(config: AppConfig): readonly string[];
