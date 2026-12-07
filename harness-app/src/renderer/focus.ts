// F6 и Shift+F6 (команды окна ядра) идут по областям окна: вкладки и виды в порядке разметки, по кругу.

const STOPS = '#shell [role="tablist"], #shell .view iframe';

export function moveFocus(step: 1 | -1): void {
  // Модальный диалог держит фокус у себя.
  if (document.querySelector('dialog[open]')) return;
  const stops = [...document.querySelectorAll<HTMLElement>(STOPS)].filter((n) => !n.closest('[hidden], [inert]') && n.offsetParent !== null && (n.getAttribute('role') !== 'tablist' || n.childElementCount > 0));
  if (stops.length === 0) return;
  const active = document.activeElement;
  const at = stops.findIndex((n) => n === active || n.contains(active));
  const next = stops[at === -1 ? (step === 1 ? 0 : stops.length - 1) : (at + step + stops.length) % stops.length];
  if (!next) return;
  (next.querySelector<HTMLElement>('[role="tab"][aria-selected="true"]') ?? next).focus();
}
