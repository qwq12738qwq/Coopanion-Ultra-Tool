import type { en } from './strings.ts';

export const S: Partial<typeof en> = {
  navLabel: 'Sélection automatique',
  pageTitle: 'Sélection automatique',
  modeNormal: 'Mode normal',
  modeDev: 'Mode développement',
  thresholdLabel: 'Échecs consécutifs avant de passer',
  thresholdHint: 'Lorsque le même fournisseur échoue ce nombre de fois de suite, il est ignoré et le suivant est utilisé. Seul le nombre est enregistré pour l’instant ; il prendra effet une fois connecté au backend.',
  orderTitle: (mode: string) => `Ordre de priorité — ${mode}`,
  usingNow: (name: string) => `En cours d’utilisation : ${name}`,
  emptyList: 'Liste vide : ajoutez un fournisseur depuis « Non ajouté » ci-dessous.',
  noProviders: 'Aucun fournisseur pour le moment. Ils apparaîtront ici une fois ajoutés.',
  inUse: 'En cours',
  unavailable: 'Indisponible',
  allUnavailable: 'Aucun fournisseur disponible : tous les fournisseurs de la liste sont actuellement indisponibles.',
  moveUp: 'Monter',
  moveDown: 'Descendre',
  dragReorder: 'Glisser pour réordonner',
  loadFailed: (msg: string) => `Échec de lecture de la liste des fournisseurs : ${msg}`,
  footnote: (key: string) => `Prototype : aperçu de l’ordre des fournisseurs uniquement, sans modifier leur configuration ; il prendra effet une fois connecté — après ce nombre d’échecs consécutifs, il passe au fournisseur suivant, la récupération se fait par une sonde horaire, et les sondes tournent côté backend pendant que cette page ne fait que lire l’état. L’ordre et le nombre vivent uniquement dans ce navigateur (clé localStorage : ${key}).`,
  loading: 'Chargement…',
};
