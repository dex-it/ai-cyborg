/** Имя семейства либо пустая строка - шрифт по умолчанию. */
export function parseFamily(raw: unknown): string {
  const family = typeof raw === 'string' ? raw.trim() : '';
  return family.length <= 200 && !/[\u0000-\u001f\u007f]/.test(family) ? family : '';
}
