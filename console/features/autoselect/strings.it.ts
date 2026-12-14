import type { en } from './strings.ts';

export const S: Partial<typeof en> = {
  navLabel: 'Selezione automatica',
  pageTitle: 'Selezione automatica',
  modeNormal: 'Modalità normale',
  modeDev: 'Modalità sviluppo',
  thresholdLabel: 'Soglia prevista',
  orderTitle: (mode: string) => `Ordine di priorità — ${mode}`,
  usingNow: (name: string) => `In uso ora: ${name}`,
  emptyList: 'Elenco vuoto: aggiungi un fornitore da “Non aggiunto” qui sotto.',
  noProviders: 'Ancora nessun fornitore. Appariranno qui una volta aggiunti.',
  inUse: 'In uso',
  moveUp: 'Sposta su',
  moveDown: 'Sposta giù',
  dragReorder: 'Trascina per riordinare',
  loadFailed: (msg: string) => `Impossibile leggere l’elenco dei fornitori: ${msg}`,
  footnote: (key: string) => `Prototipo: mostra in anteprima solo l’ordine dei fornitori, non modifica mai la loro configurazione e diventerà effettivo una volta collegato — dopo il numero previsto di errori consecutivi passa al fornitore successivo, il recupero avviene con un sondaggio orario, i sondaggi sono eseguiti dal backend mentre questa pagina legge solo lo stato. Ordine e soglia vivono solo in questo browser (chiave localStorage: ${key}).`,
  loading: 'Caricamento…',
};
