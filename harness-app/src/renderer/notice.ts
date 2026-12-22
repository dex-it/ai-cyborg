// Сообщения самого окна: <dialog> вместо alert, который запирает окно вместе с фреймами и не оформляется.
// Вопросы и сообщения плагинов идут не сюда, а в слой окна ядра (`WindowLayerView`).

import { button, el } from './dom.ts';

export function notice(title: string, text: string): void {
  const dialog = el('dialog', 'layer-dialog app-notice');
  dialog.setAttribute('aria-label', title);
  const actions = el('div', 'layer-actions');
  actions.append(button('Закрыть', () => dialog.close()));
  dialog.append(el('h3', '', title), el('p', '', text), actions);
  dialog.addEventListener('close', () => dialog.remove());
  document.body.append(dialog);
  dialog.showModal();
}
