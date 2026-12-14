import type { en } from './strings.ts';

export const S: Partial<typeof en> = {
  navLabel: 'Seleção automática',
  pageTitle: 'Seleção automática',
  modeNormal: 'Modo normal',
  modeDev: 'Modo de desenvolvimento',
  thresholdLabel: 'Falhas consecutivas antes de pular',
  thresholdHint: 'Quando o mesmo provedor falha esse número de vezes seguidas, ele é pulado e o próximo é usado. Por enquanto apenas o número é salvo; entrará em vigor quando conectado ao backend.',
  orderTitle: (mode: string) => `Ordem de prioridade — ${mode}`,
  usingNow: (name: string) => `Em uso agora: ${name}`,
  emptyList: 'Lista vazia: adicione um provedor em “Não adicionados” abaixo.',
  noProviders: 'Nenhum provedor ainda. Eles aparecerão aqui quando forem adicionados.',
  inUse: 'Em uso',
  unavailable: 'Indisponível',
  allUnavailable: 'Nenhum provedor disponível: todos os provedores da lista estão indisponíveis no momento.',
  moveUp: 'Subir',
  moveDown: 'Descer',
  dragReorder: 'Arrastar para reordenar',
  loadFailed: (msg: string) => `Falha ao ler a lista de provedores: ${msg}`,
  footnote: (key: string) => `Protótipo: apenas pré-visualiza a ordem dos provedores, nunca altera sua configuração e entrará em vigor ao conectar — após esse número de falhas consecutivas, passa ao próximo provedor, a recuperação é por sondagem horária, e a sondagem roda no backend enquanto esta página apenas lê o estado. A ordem e o número vivem apenas neste navegador (chave localStorage: ${key}).`,
  loading: 'Carregando…',
};
