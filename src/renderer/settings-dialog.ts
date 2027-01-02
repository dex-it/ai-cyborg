import { SETTINGS_SECTIONS, type SettingsSection } from '../shared/settings';
import { byId } from './dom';
import { bindTablist, selectTab } from './tabs';

/** Раздел окна: hide зовётся и при смене раздела, и при закрытии окна - там стирается введённое и раскрытое. */
export interface SettingsPage {
  show(): unknown;
  hide(): void;
}

/** Окно «Настройки»: список разделов слева, раздел справа; данные раздела запрашиваются, когда его открыли. */
export class SettingsDialog {
  private readonly dialog = byId<HTMLDialogElement>('settings-dialog');
  private current: SettingsSection | null = null;

  constructor(private readonly pages: Record<SettingsSection, SettingsPage>) {
    bindTablist(byId('settings-nav'), 'Разделы настроек');
    for (const section of SETTINGS_SECTIONS) {
      const tab = this.tab(section);
      selectTab(tab, false);
      tab.addEventListener('click', () => this.select(section));
    }
    byId('settings-close').addEventListener('click', () => this.dialog.close());
    // Событие close приходит позже самого закрытия: окно уже могли открыть снова.
    this.dialog.addEventListener('close', () => {
      if (!this.dialog.open) this.leave();
    });
  }

  get section(): SettingsSection | null {
    return this.dialog.open ? this.current : null;
  }

  /** Без раздела - «Общие», у открытого окна раздел остаётся прежним. */
  open(section?: SettingsSection): void {
    // Открытое окно могло оказаться под другим модальным: повторный показ поднимает его.
    if (this.dialog.open) this.dialog.close();
    else this.leave();
    this.dialog.showModal();
    const target = section ?? this.current ?? 'general';
    this.select(target);
    this.tab(target).focus();
  }

  /** Раздел открывает Cyborg, а не человек: начатый в другом разделе ввод без согласия не прерывается. */
  mayOpen(section: SettingsSection, question: string): boolean {
    return !this.section || this.section === section || confirm(question);
  }

  private tab(section: SettingsSection): HTMLElement {
    return byId(`settings-tab-${section}`);
  }

  private select(section: SettingsSection): void {
    if (section === this.current) return;
    this.leave();
    this.current = section;
    selectTab(this.tab(section), true);
    byId(`settings-${section}`).hidden = false;
    byId('settings-pages').scrollTop = 0;
    this.pages[section].show();
  }

  private leave(): void {
    const section = this.current;
    if (!section) return;
    this.current = null;
    selectTab(this.tab(section), false);
    byId(`settings-${section}`).hidden = true;
    this.pages[section].hide();
  }
}
