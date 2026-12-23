// Окно «Новый воркспейс»: первый запуск и «Воркспейс → Создать…». Существующий файл не перезаписывается, окно предлагает
// открыть именно его. «Отмена» ничего не создаёт.

import type { AppApi } from '../main/preload.ts';
import { byId } from './dom.ts';
import { canCreateWorkspace, fileAfterDir, fileAfterEdit, fileAfterName, initialFileField, type FileField } from './workspace-form.ts';

const messageOf = (error: unknown): string => (error instanceof Error ? error.message : String(error));

export function workspaceDialog(api: AppApi): { open(): Promise<void> } {
  const dialog = byId('workspace-dialog', HTMLDialogElement);
  const name = byId('workspace-name', HTMLInputElement);
  const file = byId('workspace-file', HTMLInputElement);
  const create = byId('workspace-create', HTMLButtonElement);
  const error = byId('workspace-error', HTMLElement);
  const existing = byId('workspace-open-existing', HTMLButtonElement);
  let sep = '/';
  let field: FileField = initialFileField('');
  let busy = false;

  const refresh = (): void => {
    create.disabled = busy || !canCreateWorkspace(name.value, file.value);
  };
  const say = (text: string): void => {
    error.textContent = text;
    error.hidden = text === '';
    existing.hidden = true;
  };
  const set = (next: FileField): void => {
    field = next;
    file.value = next.value;
    say('');
    refresh();
  };

  name.addEventListener('input', () => set(fileAfterName(field, name.value, sep)));
  file.addEventListener('input', () => set(fileAfterEdit(field, file.value)));
  byId('workspace-pick-dir', HTMLButtonElement).addEventListener('click', () => {
    const current = file.value;
    const near = current.slice(0, Math.max(current.lastIndexOf('/'), current.lastIndexOf('\\'))) || field.dir;
    void api.pickWorkspaceDir(near).then((dir) => {
      if (dir) set(fileAfterDir({ ...field, value: file.value }, name.value, dir, sep));
    }, (failed: unknown) => say(messageOf(failed)));
  });
  byId('workspace-cancel', HTMLButtonElement).addEventListener('click', () => dialog.close());
  existing.addEventListener('click', () => {
    void api.openOfferedWorkspace(file.value.trim()).then(() => dialog.close(), (failed: unknown) => say(messageOf(failed)));
  });
  byId('workspace-form', HTMLFormElement).addEventListener('submit', (event) => {
    event.preventDefault();
    if (create.disabled) return;
    busy = true;
    say('');
    refresh();
    void api
      .createWorkspace({ name: name.value.trim(), file: file.value.trim() })
      .then((reply) => {
        if (reply.exists) {
          say(`Файл ${file.value.trim()} уже есть и не будет перезаписан.`);
          existing.hidden = false;
        } else if (reply.error !== undefined) say(reply.error);
        else dialog.close();
      })
      .catch((failed: unknown) => say(messageOf(failed)))
      .finally(() => {
        busy = false;
        refresh();
      });
  });

  return {
    async open() {
      if (dialog.open) return;
      const form = await api.workspaceForm();
      if (dialog.open) return;
      sep = form.sep;
      name.value = '';
      set(initialFileField(form.home));
      dialog.showModal();
    },
  };
}
