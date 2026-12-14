import type { en } from './strings.ts';

export const S: Partial<typeof en> = {
  navLabel: '자동 선택',
  pageTitle: '자동 선택',
  modeNormal: '일반 모드',
  modeDev: '개발 모드',
  thresholdLabel: '연속 실패 몇 번 뒤에 건너뛸지',
  thresholdHint: '같은 공급자가 이 횟수만큼 연속으로 실패하면 건너뛰고 다음을 사용합니다. 지금은 숫자만 저장하며 백엔드 연결 후 적용됩니다.',
  orderTitle: (mode: string) => `${mode} 우선순위`,
  usingNow: (name: string) => `현재 사용 중: ${name}`,
  emptyList: '목록이 비어 있습니다. 아래 “추가되지 않음”에서 공급자를 추가하세요.',
  noProviders: '아직 공급자가 없습니다. 추가되면 여기에 표시됩니다.',
  inUse: '사용 중',
  unavailable: '사용 불가',
  allUnavailable: '사용 가능한 공급자가 없습니다. 목록의 공급자가 모두 현재 사용할 수 없습니다.',
  moveUp: '위로 이동',
  moveDown: '아래로 이동',
  dragReorder: '드래그하여 순서 변경',
  loadFailed: (msg: string) => `공급자 목록을 읽지 못했습니다: ${msg}`,
  footnote: (key: string) => `프로토타입 페이지: 공급자 순서만 미리 보며 공급자 설정은 변경하지 않고, 백엔드 연결 후 적용됩니다——연속 실패가 위 횟수에 도달하면 다음 공급자로 넘어가고 매시간 탐색으로 복구되며, 탐색은 백엔드가 실행하고 이 페이지는 상태만 읽습니다. 순서와 횟수는 이 브라우저(localStorage 키: ${key})에만 저장됩니다.`,
  loading: '로딩 중…',
};
