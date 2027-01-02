import type { CyborgModel, CyborgView } from './cyborg.ts';

/** Вывод терминала с номером последнего знака: повтор того, что уже пришло буфером, окно отбросит. */
export interface CyborgOutput {
  data: string;
  end: number;
}

export interface CyborgWindowApi {
  platform: string;
  open(): Promise<{ output: CyborgOutput; view: CyborgView; font: string }>;
  enable(on: boolean): Promise<void>;
  setModel(model: CyborgModel): Promise<void>;
  restart(): Promise<void>;
  /** Строка - почему нажатие не исполнено. */
  press(card: string, yes: boolean): Promise<string | undefined>;
  write(data: string): void;
  resize(cols: number, rows: number): void;
  onData(listener: (output: CyborgOutput) => void): void;
  onView(listener: (view: CyborgView) => void): void;
  onFont(listener: (family: string) => void): void;
}
