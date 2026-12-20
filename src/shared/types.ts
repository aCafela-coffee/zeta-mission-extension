export type EvaluationMessage = Pick<ObservedMessage, 'id' | 'role' | 'speakerName' | 'text'> & {
  isTarget: boolean;
};
export type ContextIssue = 'missing_history' | 'missing_user' | 'window_limit' | 'message_too_long';
export interface MissionEvaluationContext {
  firstMessageNumber: number;
  complete: boolean;
  issue?: ContextIssue;
}
export interface ContextHold {
  messageId: string;
  messageVersion: number;
  reason: ContextIssue;
}
export type EvaluationTrigger = 'new_reply' | 'context_recovered';

export type MessageRole = 'user' | 'character' | 'narrator';

export type ThemeMode = 'dark' | 'light';

/**
 * DOM 어댑터가 추출해 논리 타임라인으로 정규화한 채팅 메시지.
 */
export interface ObservedMessage {
  /** 제타 DOM의 data-key 또는 안정적 식별자 */
  id: string;
  /** 가상 스크롤 목록의 순번(없으면 타임라인 삽입 순서) */
  index: number;
  role: MessageRole;
  /** 발화자 표시 이름(캐릭터명 또는 사용자) */
  speakerName?: string;
  /** 캐릭터 아바타 이미지 URL (가능한 경우) */
  avatarUrl?: string;
  /** 정규화된 메시지 본문 텍스트 */
  text: string;
  /** 본문 내용 해시 (수정/재생성 감지용) */
  contentHash: string;
  /** 같은 메시지(또는 같은 턴의 재생성)에 대한 단조 증가 버전 */
  version: number;
  /** 같은 턴에 속하는 답변 묶음 ID (재생성 시 동일 턴으로 집계) */
  turnGroupId: string;
  /** 스트리밍 완료 및 확정 여부 */
  isFinalized: boolean;
  /** 현재 가상 스크롤 뷰포트 바깥으로 언마운트되었는지 여부 */
  isOffscreen: boolean;
  /** 연속해서 관찰한 DOM 구간의 첫 index. 직접 구성한 단일 목록에서는 생략한다. */
  observedStart?: number;
  /** 재인덱싱 뒤 분리된 구간을 다시 연결하려면 공통 메시지가 필요하다. */
  requiresOverlap?: boolean;
  /** 변형(재생성) 표시 문자열(예: "2/2")이 관찰된 경우 */
  variantLabel?: string;
  /** 최초 관찰 시각 (epoch ms) */
  firstSeenAt: number;
  /** 마지막 갱신 시각 (epoch ms) */
  updatedAt: number;
}

/**
 * 채팅방 메타데이터 (캐릭터 공개 정보 + 방 식별).
 */
export interface RoomContext {
  roomId: string;
  characterName: string;
  characterAvatarUrl?: string;
  /** 공개 프로필/인트로 요약 (미션 생성에만 최소한으로 사용) */
  characterProfile?: string;
  /** 현재 페이지 테마 */
  theme: ThemeMode;
  /** 상단 고정 헤더의 하단 Y 좌표(px) — 확장 카드 배치 기준 */
  headerBottomPx: number;
  /** 채팅 컬럼의 좌우 경계 (넓은 창에서 중앙 컬럼 정렬용) */
  chatColumnRect?: {
    left: number;
    width: number;
  };
}

/**
 * DOM 어댑터가 방출하는 최신 관찰 스냅샷.
 */
export interface ChatObservationSnapshot {
  roomId?: string;
  source: 'top-frame' | 'pingpong-frame';
  characterName?: string;
  characterAvatarUrl?: string;
  characterProfile?: string;
  messages: ObservedMessage[];
  /** 현재 캐릭터 답변이 스트리밍 중인지 여부 */
  isStreaming: boolean;
  /** 이번 스냅샷에서 수정·삭제·재생성으로 인해 재계산이 필요한 변화가 있었는지 */
  mutationKind: 'none' | 'append' | 'stream' | 'edit' | 'regenerate' | 'delete';
  /** 수정/삭제/재생성이 발생한 기준 메시지 ID */
  affectedMessageId?: string;
  /** 이번 스냅샷에서 실제 삭제로 확정된 메시지 ID 목록 (삭제 시에만 존재) */
  deletedMessageIds?: string[];
  observedAt: number;
}

/**
 * Gemini 생성 모델(gemini-helium)이 제안하는 미션 후보 1건.
 */
export interface MissionCandidate {
  id: string;
  description: string;
  successCriteria: string[];
  failureCriteria: string[];
  invalidCriteria: string[];
  hint: string;
}

export type SingleMissionStatus = 'active' | 'succeeded' | 'failed';

/**
 * 채팅방에서 동시에 진행·관리되는 개별 비밀 미션 항목 (최대 3개 동시 활성).
 */
export interface RoomMissionItem extends MissionCandidate {
  roomId: string;
  characterName: string;
  characterAvatarUrl?: string;
  /** 미션 생성 시점의 마지막 메시지 ID (소급 판정 방지 경계) */
  boundaryMessageId: string | null;
  /** 미션 생성 시점의 마지막 메시지 인덱스 */
  boundaryIndex: number;
  /** 미션 생성(시작) 시점 타임스탬프 */
  startedAt: number;
  status: SingleMissionStatus;
  /** 사용자가 이 미션의 힌트를 열어봤는지 여부 */
  hintRevealed: boolean;
  /** 마지막 판정 결과 */
  lastVerdict: EvaluationVerdict | null;
  /** 이 미션이 달성/실패로 확정된 기준 메시지 ID·버전 (수정/삭제/재생성 무효화용) */
  resolvedMessageId: string | null;
  resolvedMessageVersion: number;
  /** 달성 시 저장된 기념 카드 ID */
  achievementId: string | null;
  /** 달성 시 캐릭터 답변 요약 */
  achievedReplyText?: string;
  /** 실패 시 짧은 안내 */
  failureSummary?: string;
  /**
   * 금지 조건(failureCriteria) 위반이 없음을 완전한 문맥으로 확인한 마지막 메시지 ID.
   * 긴 대화에서 슬라이딩 윈도우로 초기 메시지가 전송 창 밖으로 밀려나더라도,
   * 직전까지 이미 검증된 구간과 현재 전송 창이 이어지면 미검증 공백 없이 판정을 계속할 수 있다.
   */
  verifiedCleanMessageId?: string | null;
  contextHold?: ContextHold | null;
  /** 현재 미션의 소요 턴 수 */
  elapsedTurns: number;
}

/** 하위 호환 타입 별칭 (개별 활성 미션 참조용) */
export type ActiveMission = RoomMissionItem;

export type RoomMissionPhase = 'idle' | 'generating' | 'active' | 'completed';

export type EvaluationVerdict = 'success' | 'failure' | 'invalid' | 'in_progress';

export interface CriterionScore {
  key: string;
  group: 'success' | 'failure' | 'invalid';
  criterion: string;
  probability: number;
  polarity: 'true' | 'false' | 'uncertain';
}

export interface MissionEvaluationItem {
  missionId: string;
  verdict: EvaluationVerdict;
  /** 내부 로직 검증·실험용 점수 목록 (사용자 UI에는 확률을 표시하지 않음) */
  scores: CriterionScore[];
  reason?: string;
}

/**
 * 활성 미션별 개별 Decisions API 호출을 병렬 실행해 집계한 판정 결과.
 */
export interface BatchEvaluationResult {
  roomId: string;
  messageId: string;
  messageVersion: number;
  results: MissionEvaluationItem[];
  evaluatedAt: number;
}

/** 단일 미션 판정 결과 (실험·단위 테스트 호환용) */
export interface EvaluationResult {
  roomId: string;
  missionId: string;
  messageId: string;
  messageVersion: number;
  verdict: EvaluationVerdict;
  scores: CriterionScore[];
  reason?: string;
  evaluatedAt: number;
}

export type AppErrorCode =
  | 'CONSENT_REQUIRED'
  | 'MISSING_KEY'
  | 'INVALID_KEY'
  | 'RATE_LIMITED'
  | 'TIMEOUT'
  | 'NETWORK_ERROR'
  | 'INVALID_RESPONSE'
  | 'UNKNOWN';

export interface AppError {
  code: AppErrorCode;
  message: string;
  retryable: boolean;
  requiresSettings?: boolean;
  retryAfterMs?: number;
}

/**
 * 방별 미션 상태 (chrome.storage.local 저장 대상 — 전체 대화 원문은 저장하지 않음).
 * 한 방에서 최대 3개의 미션이 동시에 활성화되어 사용자가 자유롭게 도전한다.
 */
export interface RoomMissionState {
  roomId: string;
  phase: RoomMissionPhase;
  /** 동시에 표시·추적되는 미션 목록 (일반적으로 3개) */
  missions: RoomMissionItem[];
  /** 상단 미션 보드 접힘 여부 */
  collapsed: boolean;
  /** 현재 판정 요청이 진행 중인지 여부 */
  isEvaluating: boolean;
  /** 마지막으로 판정을 완료한 메시지 식별자 (중복 판정 방지) */
  lastEvaluatedMessageId: string | null;
  lastEvaluatedMessageVersion: number;
  /** 마지막으로 판정 실패해 재시도가 필요한 대상 메시지 */
  pendingRetryTarget: {
    missionIds?: string[];
    trigger?: EvaluationTrigger;
    messageId: string;
    messageVersion: number;
  } | null;
  /** 카드 교체 오류는 새로고침 후에도 해당 카드만 재시도할 수 있도록 대상을 함께 저장한다. */
  error: (AppError & { retryMissionId?: string }) | null;
  /** 최근 달성 축하 배너에 표시할 미션 정보 (닫기 시 null, 남은 미션은 계속 진행) */
  celebrating: {
    achievementId: string;
    missionId: string;
    missionDescription: string;
    achievedReplyText: string;
    turnsTaken: number;
  } | null;
  updatedAt: number;
}

/**
 * 미션 달성 기념 카드 (chrome.storage.local 저장).
 */
export interface AchievementRecord {
  id: string;
  roomId: string;
  missionId: string;
  missionDescription: string;
  characterName: string;
  characterAvatarUrl?: string;
  /** 달성 순간의 캐릭터 답변 텍스트 */
  achievedReply: string;
  /** 달성 기준 메시지 ID 및 버전 (수정/삭제/재생성 시 무효화 대조용) */
  messageId: string;
  messageVersion: number;
  achievedAt: number;
  turnsTaken: number;
}

export interface UserConsentState {
  granted: boolean;
  updatedAt: number;
  version: number;
}

export interface ExtensionStatusSummary {
  consent: UserConsentState;
  hasApiKey: boolean;
  achievementsCount: number;
  debugMode: boolean;
}

/**
 * 디버그 모드에서 판정/관찰 흐름을 실시간 추적하기 위한 메모리 전용 진단 로그 (스토리지 미저장, 키 미포함).
 */
export interface DebugLogEntry {
  at: number;
  event: string;
  detail: string;
}

export interface DebugEvaluationSnapshot {
  evaluatedAt: number;
  messageId: string;
  messageVersion: number;
  targetText: string;
  hasCompletePostBoundaryContext: boolean;
  ranges?: Array<MissionEvaluationContext & { label: string; lastMessageNumber: number }>;
  postBoundaryCount: number;
  results: MissionEvaluationItem[];
  error?: string;
}
