import type { en } from './strings.ts';

export const S: Partial<typeof en> = {
  navLabel: 'Selección automática',
  pageTitle: 'Selección automática',
  modeNormal: 'Modo normal',
  modeDev: 'Modo desarrollo',
  thresholdLabel: 'Umbral previsto',
  orderTitle: (mode: string) => `Orden de prioridad — ${mode}`,
  usingNow: (name: string) => `En uso ahora: ${name}`,
  emptyList: 'Lista vacía: agrega un proveedor desde «No agregado» abajo.',
  noProviders: 'Aún no hay proveedores. Aparecerán aquí cuando se agreguen.',
  inUse: 'En uso',
  moveUp: 'Subir',
  moveDown: 'Bajar',
  dragReorder: 'Arrastrar para reordenar',
  loadFailed: (msg: string) => `No se pudo leer la lista de proveedores: ${msg}`,
  footnote: (key: string) => `Prototipo: solo previsualiza el orden de proveedores, nunca cambia su configuración y entrará en vigor al conectarse — tras el número previsto de fallas consecutivas pasa al siguiente proveedor, la recuperación es por un sondeo horario, y el sondeo lo ejecuta el backend mientras esta página solo lee el estado. El orden y el umbral viven solo en este navegador (clave de localStorage: ${key}).`,
  loading: 'Cargando…',
};
