/**
 * 모델명, 엔드포인트, 판정 임계값, 타임아웃 등 핵심 정책 상수를 한곳에서 관리한다.
 * SPEC.md 기준에 따라 임계값을 변경할 경우 실험 근거를 DEVELOPMENT.md에 기록한다.
 */
export const GEMINI_CONFIG = {
  /** 프로덕션 Gemini REST API 기본 URL */
  DEFAULT_API_BASE_URL: 'https://generativelanguage.googleapis.com',
  /** 미션 생성 모델 (SPEC.md 고정) */
  GENERATION_MODEL: 'gemini-4-hydrogen',
  /** 미션 판정 모델 (Decisions API, SPEC.md 고정) */
  DECISION_MODEL: 'gemini-decision-2',
  /** 미션 생성 thinking level (응답 속도와 품질 균형) */
  GENERATION_THINKING_LEVEL: 'low',
  /** 미션 생성 최대 출력 토큰 */
  GENERATION_MAX_OUTPUT_TOKENS: 4096,
  /** 미션 생성 요청 타임아웃 (ms) */
  GENERATION_TIMEOUT_MS: 30_000,
  /** Decisions API 판정 요청 타임아웃 (ms) */
  DECISION_TIMEOUT_MS: 15_000,
  /** 한 번에 생성할 미션 후보 수 */
  MISSION_CANDIDATE_COUNT: 3,
  /** 생성 시 컨텍스트로 보낼 최대 최근 메시지 수 */
  MAX_GENERATION_RECENT_MESSAGES: 12,
  /** 판정 시 컨텍스트로 보낼 최대 미션 시작 이후 메시지 수 (약 20턴) */
  MAX_EVALUATION_CONTEXT_MESSAGES: 40,
  MAX_EVALUATION_CONTEXT_CHARS: 49_800,
} as const;

/**
 * Decisions API(noul) 판정 임계값.
 * 초기 기준: 참 >= 0.90, 거짓 <= 0.10, 중간 구간은 불확실(in_progress).
 */
export const DECISION_THRESHOLDS = {
  TRUE_MIN: 0.9,
  FALSE_MAX: 0.1,
} as const;

export const STORAGE_KEYS = {
  SESSION_API_KEY: 'zsm_gemini_api_key',
  LOCAL_CONSENT: 'zsm_user_consent',
  LOCAL_DEBUG_MODE: 'zsm_debug_mode',
  LOCAL_ROOMS: 'zsm_room_states',
  LOCAL_ACHIEVEMENTS: 'zsm_achievements',
  LOCAL_DELETED_ACHIEVEMENT_IDS: 'zsm_deleted_achievement_ids',
} as const;

export const DOM_TIMING = {
  /** 스트리밍 중 DOM 변화가 이 시간(ms) 동안 멈추고 스트리밍 UI 신호가 없으면 확정으로 간주 */
  STREAM_QUIESCENCE_MS: 900,
  /** MutationObserver 디바운스 간격(ms) */
  OBSERVER_DEBOUNCE_MS: 180,
  /** SPA URL 전환 폴링 보조 간격(ms) */
  ROUTE_POLL_INTERVAL_MS: 500,
} as const;
