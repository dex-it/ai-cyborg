// Какие плагины включены. Список поставки приходит с бандлом (dist/bundle.json), а решает человек: его `cyborg.json`.
// Приложение дописывает в него только плагины, которых этому userData ещё не предлагало: новый бандл или новый плагин
// в нём включаются сами, а убранный человеком обратно не возвращается.

export interface EnabledPlan {
  /** Что записать в cyborg.json; `undefined` - файл не трогать. */
  readonly config?: Record<string, unknown>;
  /** Всё, что уже предлагалось. */
  readonly offered: readonly string[];
}

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);

/** `config`: `undefined` - файла нет. */
export function planEnabled(config: unknown, offered: readonly string[], delivery: readonly string[]): EnabledPlan {
  const all = [...new Set([...offered, ...delivery])];
  if (config === undefined) return { config: { plugins: { enabled: [...delivery] } }, offered: all };
  // Чужую форму не чиним: о ней скажет ядро.
  if (!isRecord(config) || !isRecord(config.plugins) || !Array.isArray(config.plugins.enabled)) return { offered };
  const enabled = config.plugins.enabled as unknown[];
  const fresh = delivery.filter((id) => !offered.includes(id) && !enabled.includes(id));
  if (fresh.length === 0) return { offered: all };
  return { config: { ...config, plugins: { ...config.plugins, enabled: [...enabled, ...fresh] } }, offered: all };
}
