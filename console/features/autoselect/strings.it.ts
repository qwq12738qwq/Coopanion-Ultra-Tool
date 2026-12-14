import type { en } from './strings.ts';

export const S: Partial<typeof en> = {
  navLabel: 'Selezione automatica',
  pageTitle: 'Selezione automatica',
  modeNormal: 'Modalità normale',
  modeDev: 'Modalità sviluppo',
  thresholdLabel: 'Errori consecutivi prima di saltare',
  thresholdHint: 'Quando lo stesso fornitore fallisce questo numero di volte di seguito, viene saltato e si usa il successivo. Per ora viene salvato solo il numero; sarà effettivo dopo il collegamento al backend.',
  orderTitle: (mode: string) => `Ordine di priorità — ${mode}`,
  usingNow: (name: string) => `In uso ora: ${name}`,
  emptyList: 'Elenco vuoto: aggiungi un fornitore da “Non aggiunto” qui sotto.',
  noProviders: 'Ancora nessun fornitore. Appariranno qui una volta aggiunti.',
  inUse: 'In uso',
  unavailable: 'Non disponibile',
  allUnavailable: 'Nessun fornitore disponibile: tutti i fornitori dell’elenco al momento non sono disponibili.',
  moveUp: 'Sposta su',
  moveDown: 'Sposta giù',
  dragReorder: 'Trascina per riordinare',
  loadFailed: (msg: string) => `Impossibile leggere l’elenco dei fornitori: ${msg}`,
  footnote: (key: string) => `Prototipo: mostra in anteprima solo l’ordine dei fornitori, non modifica mai la loro configurazione e diventerà effettivo una volta collegato — dopo quel numero di errori consecutivi passa al fornitore successivo, il recupero avviene con un sondaggio orario, i sondaggi sono eseguiti dal backend mentre questa pagina legge solo lo stato. Ordine e numero vivono solo in questo browser (chiave localStorage: ${key}).`,
  loading: 'Caricamento…',
};
