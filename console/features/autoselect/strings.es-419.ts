import type { en } from './strings.ts';

export const S: Partial<typeof en> = {
  navLabel: 'Selección automática',
  pageTitle: 'Selección automática',
  modeNormal: 'Modo normal',
  modeDev: 'Modo desarrollo',
  thresholdLabel: 'Fallas consecutivas antes de saltar',
  thresholdHint: 'Cuando el mismo proveedor falla esta cantidad de veces seguidas, se lo salta y se usa el siguiente. Por ahora solo se guarda el número; entrará en vigor al conectarse con el backend.',
  orderTitle: (mode: string) => `Orden de prioridad — ${mode}`,
  usingNow: (name: string) => `En uso ahora: ${name}`,
  emptyList: 'Lista vacía: agrega un proveedor desde «No agregado» abajo.',
  noProviders: 'Aún no hay proveedores. Aparecerán aquí cuando se agreguen.',
  inUse: 'En uso',
  unavailable: 'No disponible',
  allUnavailable: 'No hay ningún proveedor disponible: todos los proveedores de la lista no están disponibles ahora.',
  moveUp: 'Subir',
  moveDown: 'Bajar',
  dragReorder: 'Arrastrar para reordenar',
  loadFailed: (msg: string) => `No se pudo leer la lista de proveedores: ${msg}`,
  footnote: (key: string) => `Prototipo: solo previsualiza el orden de proveedores, nunca cambia su configuración y entrará en vigor al conectarse — tras esa cantidad de fallas consecutivas pasa al siguiente proveedor, la recuperación es por un sondeo horario, y el sondeo lo ejecuta el backend mientras esta página solo lee el estado. El orden y la cantidad viven solo en este navegador (clave de localStorage: ${key}).`,
  loading: 'Cargando…',
};
