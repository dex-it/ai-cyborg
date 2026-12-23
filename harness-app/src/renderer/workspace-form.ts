// Поля окна «Новый воркспейс» (FR-1030): путь файла следует за именем, пока поле файла не правили. Как в приложении из корня.

const FORBIDDEN_IN_NAME = /[/\\:*?"<>|\u0000-\u001f]/g;
const FALLBACK_FILE = 'workspace.cyws';

/** Имя файла по умолчанию: `<имя>.cyws`; имя из одних запрещённых знаков дают пустую строку. */
export function defaultWorkspaceFile(name: string, dir: string, sep: string): string {
  const slug = name.replace(FORBIDDEN_IN_NAME, '').trim();
  return slug ? `${dir}${sep}${slug}.cyws` : '';
}

/** Каталог выбран кнопкой «Папка…»: имя файла остаётся, меняется только папка. */
export function withDirectory(file: string, dir: string, sep: string): string {
  const name = file.slice(Math.max(file.lastIndexOf('/'), file.lastIndexOf('\\')) + 1);
  return `${dir.replace(/[/\\]+$/, '')}${sep}${name}`;
}

/** Каталог хранится отдельно от значения, чтобы выбор «Папка…» не считался правкой файла. */
export interface FileField {
  readonly value: string;
  readonly edited: boolean;
  readonly dir: string;
}

export const initialFileField = (home: string): FileField => ({ value: '', edited: false, dir: home });

export function fileAfterName(field: FileField, name: string, sep: string): FileField {
  return field.edited ? field : { ...field, value: defaultWorkspaceFile(name, field.dir, sep) };
}

export const fileAfterEdit = (field: FileField, value: string): FileField => ({ ...field, value, edited: true });

export function fileAfterDir(field: FileField, name: string, dir: string, sep: string): FileField {
  const fromName = defaultWorkspaceFile(name, dir, sep);
  const value = field.edited && field.value ? withDirectory(field.value, dir, sep) : fromName || withDirectory(FALLBACK_FILE, dir, sep);
  return { value, edited: field.edited, dir };
}

export const canCreateWorkspace = (name: string, file: string): boolean => !!(name.trim() && file.trim());
