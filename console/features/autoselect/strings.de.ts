import type { en } from './strings.ts';

export const S: Partial<typeof en> = {
  navLabel: 'Automatische Auswahl',
  pageTitle: 'Automatische Auswahl',
  modeNormal: 'Normalmodus',
  modeDev: 'Entwicklermodus',
  thresholdLabel: 'Geplanter Schwellenwert',
  orderTitle: (mode: string) => `Priorität — ${mode}`,
  usingNow: (name: string) => `Aktuell verwendet: ${name}`,
  emptyList: 'Liste leer: Fügen Sie unten unter „Nicht hinzugefügt“ einen Anbieter hinzu.',
  noProviders: 'Noch keine Anbieter. Sie erscheinen hier, sobald sie hinzugefügt sind.',
  inUse: 'In Verwendung',
  moveUp: 'Nach oben',
  moveDown: 'Nach unten',
  dragReorder: 'Zum Sortieren ziehen',
  loadFailed: (msg: string) => `Anbieterliste konnte nicht gelesen werden: ${msg}`,
  footnote: (key: string) => `Prototyp: Zeigt nur die Anbieterreihenfolge als Vorschau, ändert keine Anbieterkonfiguration und wird erst nach dem Anschluss wirksam — nach der geplanten Zahl von Fehlern in Folge geht es zum nächsten Anbieter über, die Wiederherstellung erfolgt durch eine stündliche Prüfung, die Prüfungen laufen im Backend und diese Seite liest nur den Zustand. Reihenfolge und Schwelle liegen nur in diesem Browser (localStorage-Schlüssel: ${key}).`,
  loading: 'Laden…',
};
