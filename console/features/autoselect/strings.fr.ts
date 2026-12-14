import type { en } from './strings.ts';

export const S: Partial<typeof en> = {
  navLabel: 'Sélection automatique',
  pageTitle: 'Sélection automatique',
  modeNormal: 'Mode normal',
  modeDev: 'Mode développement',
  thresholdLabel: 'Seuil prévu',
  orderTitle: (mode: string) => `Ordre de priorité — ${mode}`,
  usingNow: (name: string) => `En cours d’utilisation : ${name}`,
  emptyList: 'Liste vide : ajoutez un fournisseur depuis « Non ajouté » ci-dessous.',
  noProviders: 'Aucun fournisseur pour le moment. Ils apparaîtront ici une fois ajoutés.',
  inUse: 'En cours',
  moveUp: 'Monter',
  moveDown: 'Descendre',
  dragReorder: 'Glisser pour réordonner',
  loadFailed: (msg: string) => `Échec de lecture de la liste des fournisseurs : ${msg}`,
  footnote: (key: string) => `Prototype : aperçu de l’ordre des fournisseurs uniquement, sans modifier leur configuration ; il prendra effet une fois connecté — après le nombre prévu d’échecs consécutifs, il passe au fournisseur suivant, la récupération se fait par une sonde horaire, et les sondes tournent côté backend pendant que cette page ne fait que lire l’état. L’ordre et le seuil vivent uniquement dans ce navigateur (clé localStorage : ${key}).`,
  loading: 'Chargement…',
};
