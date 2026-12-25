// Бросок файла ОС или строки дерева вне зон броска ничего не делает: курсор «нельзя», окно остаётся на своей странице (FR-3005).
// Строка дерева приходит в окно настоящим файлом (`ctx.drag` ядра), поэтому оба случая - тип `Files`. Перетаскивание текста и вкладок не трогается.

export interface DragLike {
  readonly type: string;
  readonly defaultPrevented: boolean;
  readonly dataTransfer: { readonly types: readonly string[]; dropEffect: string } | null;
  preventDefault(): void;
}

/** Слушатель на всплытии `window`: зона броска вида к этому времени уже отменила событие, и её оно не касается. */
export function refuseDrop(event: DragLike): void {
  const data = event.dataTransfer;
  if (event.defaultPrevented || !data?.types.includes('Files')) return;
  event.preventDefault();
  if (event.type !== 'drop') data.dropEffect = 'none';
}

export function guardDrops(target: { addEventListener(type: string, listener: (event: never) => void): void }): void {
  for (const type of ['dragenter', 'dragover', 'drop']) target.addEventListener(type, refuseDrop);
}
