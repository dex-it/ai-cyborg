export interface AppConfig {
  readonly bundle: string;
}
export function readJson(file: string): AppConfig;
export function buildDelivery(options: { readonly config: AppConfig; readonly out: string; readonly bundleDir?: string; readonly pluginsRepo?: string }): {
  readonly id: string;
  readonly version: string;
  readonly enabled: readonly string[];
};
