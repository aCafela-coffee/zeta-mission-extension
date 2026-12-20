import type { EvaluationMessage, MissionEvaluationContext } from '../shared/types';
import {
  buildDecisionRequest,
  evaluateDecisionScores,
  validateMissionCandidates,
} from '../core/evaluator';
import { GEMINI_CONFIG } from '../shared/config';
import type {
  ActiveMission,
  AppError,
  BatchEvaluationResult,
  EvaluationResult,
  MessageRole,
  MissionCandidate,
  RoomMissionItem,
} from '../shared/types';

export interface GenerateMissionsParams {
  apiKey: string;
  characterName: string;
  characterProfile?: string;
  recentMessages: Array<{
    role: MessageRole;
    speakerName?: string;
    text: string;
  }>;
  completedMissions: string[];
  /** 생성할 미션 개수 (기본 3, 개별 미션 재생성 시 1) */
  count?: number;
  /** 현재 표시 중이거나 방금 교체하려는 미션 설명 목록 (중복 방지) */
  excludeMissions?: string[];
  fetchImpl?: typeof fetch;
  apiBaseUrl?: string;
  timeoutMs?: number;
}

export type GenerateMissionsResult =
  | { ok: true; candidates: MissionCandidate[] }
  | { ok: false; error: AppError };

export interface EvaluateMissionParams {
  apiKey: string;
  roomId: string;
  mission: ActiveMission;
  targetMessage: {
    id: string;
    version: number;
    text?: string;
    speakerName?: string;
  };
  postBoundaryMessages: EvaluationMessage[];
  hasCompletePostBoundaryContext: boolean;
  fetchImpl?: typeof fetch;
  apiBaseUrl?: string;
  timeoutMs?: number;
}

export type EvaluateMissionResult =
  | { ok: true; result: EvaluationResult }
  | { ok: false; error: AppError };

export interface EvaluateMissionsParams {
  apiKey: string;
  roomId: string;
  missions: RoomMissionItem[];
  targetMessage: {
    id: string;
    version: number;
    text?: string;
    speakerName?: string;
  };
  postBoundaryMessages: EvaluationMessage[];
  hasCompletePostBoundaryContext: boolean;
  contextByMissionId?: Record<string, MissionEvaluationContext>;
  fetchImpl?: typeof fetch;
  apiBaseUrl?: string;
  timeoutMs?: number;
}

export type EvaluateMissionsResult =
  | { ok: true; result: BatchEvaluationResult }
  | { ok: false; error: AppError };

interface GeminiContentPart {
  text?: string;
  thought?: boolean;
}

interface GeminiGenerateContentResponse {
  candidates?: Array<{
    content?: {
      parts?: GeminiContentPart[];
    };
  }>;
}

interface GeminiDecisionsResponse {
  answers?: Record<string, { noul?: number; confidence?: number }>;
}

const MAX_PROFILE_CHARS = 1200;
const MAX_MESSAGE_CHARS = 600;

function buildGenerationSystemInstruction(count: number): string {
  const countRule =
    count === 1
      ? '1. 정확히 1개의 미션을 생성한다. 현재 표시 중이거나 교체 대상인 미션(excludeMissions) 및 완료된 미션(completedMissions)과 겹치지 않는 새롭고 흥미로운 전개·분위기를 유도하는 목표여야 한다.'
      : `1. 정확히 ${count}개의 서로 다른 미션을 생성한다. ${count}개는 채팅방에 동시에 표시되므로 캐릭터와 세계관에 자연스럽게 어울리되 서로 충돌하지 않고 뚜렷하게 다른 전개·분위기를 유도하는 독립적 목표여야 한다.`;

  return [
    '당신은 제타(Zeta) 캐릭터 롤플레이 채팅에서 사용자가 다음 대답을 떠올릴 수 있도록 대화 미션을 제안하는 기획자다.',
    '사용자는 제타 채팅에 별도 지시를 주입하지 않고 자연스럽게 대화하며, 캐릭터의 답변에서 목표 달성 순간을 끌어낸다.',
    '반드시 아래 규칙을 지켜 JSON 객체 {"missions": [...]}만 반환하라.',
    countRule,
    '2. 최근 대화(recentMessages)에서 이미 이루어졌거나 진행 완료된 상황, completedMissions 및 excludeMissions에 포함된 목표는 피한다.',
    '3. successCriteria는 원칙적으로 1개(불가피할 때만 최대 2개)의 간결하고 객관적인 문장으로 작성하며, 캐릭터의 답변에서 직접 관찰 가능한 사실·발언·행동만 적는다. description에 명시되지 않은 감정·태도·어조 조건은 임의로 덧붙이지 마라.',
    '4. failureCriteria는 사용자에게 의미 있는 금지 제약이 있을 때만 넣고, 그 금지 제약은 반드시 description에 명시해야 한다(예: description에 "내가 먼저 만나자고 하지 않고..."가 있으면 failureCriteria에 ["사용자가 이번 약속을 먼저 제안했다."]). description에 적지 않은 돌발 실패 조건을 임의로 만들지 마라. 금지 제약이 없으면 빈 배열 []로 둔다.',
    '5. 일반적인 대리 서술·메타/시스템 명령(OOC) 강제 차단은 시스템이 모든 미션에 자동으로 기본 적용하므로, 이런 공통 문구를 invalidCriteria에 중복 작성하지 말고 기본적으로 빈 배열 []로 둔다. 이 미션에만 고유한 특수 우회 조건이 꼭 필요할 때만 1개를 추가한다.',
    '6. 난이도, 점수, 별점, 등급, 턴 제한은 절대 포함하지 않는다. description은 따뜻하고 흥미로운 자연스러운 한국어로 쓰고, hint에는 자연스럽게 대화를 이끌 수 있는 은근하고 실행 가능한 팁 1문장을 넣는다.',
  ].join('\n');
}

function buildMissionResponseSchema(count: number) {
  return {
    type: 'OBJECT',
    required: ['missions'],
    properties: {
      missions: {
        type: 'ARRAY',
        minItems: count,
        maxItems: count,
        items: {
          type: 'OBJECT',
          required: [
            'description',
            'successCriteria',
            'failureCriteria',
            'invalidCriteria',
            'hint',
          ],
          properties: {
            description: { type: 'STRING' },
            successCriteria: {
              type: 'ARRAY',
              minItems: 1,
              maxItems: 2,
              items: { type: 'STRING' },
            },
            failureCriteria: {
              type: 'ARRAY',
              maxItems: 2,
              items: { type: 'STRING' },
            },
            invalidCriteria: {
              type: 'ARRAY',
              maxItems: 2,
              items: { type: 'STRING' },
            },
            hint: { type: 'STRING' },
          },
        },
      },
    },
  } as const;
}

function stripTrailingSlashes(url: string): string {
  return url.replace(/\/+$/, '');
}

/**
 * Gemini API 기본 URL을 결정한다.
 * 확장 번들에서는 환경변수 객체를 참조하지 않아 빌드 시 어떤 env 키도 인라인되지 않도록 보장한다.
 */
export function resolveApiBaseUrl(override?: string): string {
  if (override && override.trim().length > 0) {
    return stripTrailingSlashes(override.trim());
  }

  return stripTrailingSlashes(GEMINI_CONFIG.DEFAULT_API_BASE_URL);
}

function parseRetryAfterMs(headerValue?: string | null): number | undefined {
  if (!headerValue) return undefined;
  const trimmed = headerValue.trim();
  if (!trimmed) return undefined;

  const seconds = Number(trimmed);
  if (Number.isFinite(seconds) && seconds >= 0) {
    return Math.round(seconds * 1000);
  }

  const parsedDate = Date.parse(trimmed);
  if (!Number.isNaN(parsedDate)) {
    return Math.max(0, parsedDate - Date.now());
  }

  return undefined;
}

/**
 * HTTP 상태 코드와 응답 본문을 AppError로 정규화한다.
 * 보안상 API 키나 원시 민감 응답은 메시지에 포함하지 않는다.
 */
export function mapHttpError(
  status: number,
  bodyText: string,
  retryAfterHeader?: string | null,
): AppError {
  const looksLikeInvalidKey =
    status === 401 ||
    status === 403 ||
    (status === 400 && /API_KEY_INVALID|API key not valid/i.test(bodyText));

  if (looksLikeInvalidKey) {
    return {
      code: 'INVALID_KEY',
      message: 'Gemini API 키가 유효하지 않거나 권한이 없습니다. 설정에서 키를 다시 확인해 주세요.',
      retryable: false,
      requiresSettings: true,
    };
  }

  if (status === 429) {
    const retryAfterMs = parseRetryAfterMs(retryAfterHeader);
    return {
      code: 'RATE_LIMITED',
      message: 'Gemini 요청 한도에 도달했습니다. 잠시 후 다시 시도해 주세요.',
      retryable: true,
      ...(retryAfterMs !== undefined ? { retryAfterMs } : {}),
    };
  }

  if (status === 500 || status === 502 || status === 503 || status === 504 || status >= 500) {
    return {
      code: 'NETWORK_ERROR',
      message: 'Gemini 서버 응답이 일시적으로 불안정합니다. 잠시 후 다시 시도해 주세요.',
      retryable: true,
    };
  }

  return {
    code: 'UNKNOWN',
    message: `Gemini 요청이 실패했습니다 (HTTP ${status}). 잠시 후 다시 시도해 주세요.`,
    retryable: true,
  };
}

function mapFetchException(err: unknown): AppError {
  if (err && typeof err === 'object' && 'name' in err && err.name === 'AbortError') {
    return {
      code: 'TIMEOUT',
      message: 'Gemini 응답 시간이 초과되었습니다. 잠시 후 다시 시도해 주세요.',
      retryable: true,
    };
  }
  return {
    code: 'NETWORK_ERROR',
    message: '네트워크 연결 문제로 Gemini에 접속하지 못했습니다. 잠시 후 다시 시도해 주세요.',
    retryable: true,
  };
}

function makeInvalidResponseError(detail?: string): AppError {
  return {
    code: 'INVALID_RESPONSE',
    message: detail
      ? `Gemini 응답 형식이 올바르지 않습니다 (${detail}). 다시 시도해 주세요.`
      : 'Gemini 응답 형식이 올바르지 않습니다. 다시 시도해 주세요.',
    retryable: true,
  };
}

function truncateText(text: string, maxChars: number): string {
  const normalized = text.trim();
  if (normalized.length <= maxChars) {
    return normalized;
  }
  return `${normalized.slice(0, maxChars)}…`;
}

function buildGenerationUserPrompt(params: GenerateMissionsParams, count: number): string {
  const sections: string[] = [];

  sections.push(`캐릭터 이름: ${params.characterName.trim() || '알 수 없는 캐릭터'}`);

  if (params.characterProfile && params.characterProfile.trim().length > 0) {
    sections.push(`캐릭터 공개 설정:\n${truncateText(params.characterProfile, MAX_PROFILE_CHARS)}`);
  }

  if (params.completedMissions.length > 0) {
    const completedText = params.completedMissions
      .map((item) => item.trim())
      .filter((item) => item.length > 0)
      .map((item) => `- ${item}`)
      .join('\n');
    if (completedText) {
      sections.push(`이미 달성한 미션(중복 금지):\n${completedText}`);
    }
  }

  if (params.excludeMissions && params.excludeMissions.length > 0) {
    const excludedText = params.excludeMissions
      .map((item) => item.trim())
      .filter((item) => item.length > 0)
      .map((item) => `- ${item}`)
      .join('\n');
    if (excludedText) {
      sections.push(`현재 표시 중이거나 방금 교체하려는 미션(중복 금지):\n${excludedText}`);
    }
  }

  const recentSlice = params.recentMessages.slice(-GEMINI_CONFIG.MAX_GENERATION_RECENT_MESSAGES);
  if (recentSlice.length > 0) {
    const lines = recentSlice.map((msg) => {
      const label =
        msg.role === 'user'
          ? '사용자'
          : msg.role === 'narrator'
            ? '서술'
            : msg.speakerName?.trim() || params.characterName.trim() || '캐릭터';
      return `[${label}] ${truncateText(msg.text, MAX_MESSAGE_CHARS)}`;
    });
    sections.push(`최근 대화(이미 완료된 상황은 피하고 자연스러운 다음 전개를 제안):\n${lines.join('\n')}`);
  } else {
    sections.push('최근 대화: 아직 대화가 시작되기 전이거나 첫 인사 단계입니다.');
  }

  sections.push(
    count === 1
      ? '위 정보를 바탕으로 기존·교체 대상 미션과 겹치지 않는 새로운 대화 전개의 미션 정확히 1개를 JSON으로 생성해 주세요.'
      : `위 정보를 바탕으로 동시에 표시되어 사용자가 자유롭게 도전할 수 있는 서로 다른 전개의 미션 정확히 ${count}개를 JSON으로 생성해 주세요.`,
  );

  return sections.join('\n\n');
}

function stripOptionalJsonFence(text: string): string {
  const trimmed = text.trim();
  const fenced = /^```(?:json)?\s*([\s\S]*?)\s*```$/i.exec(trimmed);
  if (fenced && typeof fenced[1] === 'string') {
    return fenced[1].trim();
  }
  return trimmed;
}

function resolveFetchImpl(customFetch?: typeof fetch): typeof fetch {
  if (customFetch) {
    return customFetch;
  }
  // Chrome MV3 ServiceWorkerGlobalScope의 네이티브 fetch는 this가 globalThis가 아니면
  // "TypeError: Illegal invocation"을 던지므로 반드시 globalThis에 바인딩해 호출한다.
  return globalThis.fetch.bind(globalThis);
}

async function postGeminiJson<T>(options: {
  url: string;
  apiKey: string;
  body: unknown;
  timeoutMs: number;
  fetchImpl: typeof fetch;
}): Promise<{ ok: true; data: T } | { ok: false; error: AppError }> {
  const trimmedKey = options.apiKey.trim();
  if (!trimmedKey || /[^\x21-\x7E]/.test(trimmedKey)) {
    return {
      ok: false,
      error: {
        code: 'INVALID_KEY',
        message:
          'Gemini API 키 형식이 올바르지 않습니다(공백이나 허용되지 않는 문자 포함). 설정에서 키를 다시 확인해 주세요.',
        retryable: false,
        requiresSettings: true,
      },
    };
  }

  const controller = new AbortController();
  const timer = setTimeout(() => {
    controller.abort();
  }, options.timeoutMs);

  const fetchFn = options.fetchImpl;

  try {
    const response = await fetchFn(options.url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        // 쿼리 파라미터(?key=)가 아닌 헤더로만 인증한다.
        'x-goog-api-key': trimmedKey,
      },
      body: JSON.stringify(options.body),
      signal: controller.signal,
    });

    if (!response.ok) {
      const bodyText = await response.text().catch(() => '');
      return {
        ok: false,
        error: mapHttpError(response.status, bodyText, response.headers.get('retry-after')),
      };
    }

    const rawText = await response.text();
    try {
      const parsed = JSON.parse(rawText) as T;
      return { ok: true, data: parsed };
    } catch {
      return {
        ok: false,
        error: makeInvalidResponseError('JSON 파싱 실패'),
      };
    }
  } catch (err) {
    return {
      ok: false,
      error: mapFetchException(err),
    };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Gemini 생성 모델(gemini-helium)의 전체 생성·개별 교체 응답에서 스키마와 중복을 검증한다.
 */
export async function generateMissions(
  params: GenerateMissionsParams,
): Promise<GenerateMissionsResult> {
  const fetchImpl = resolveFetchImpl(params.fetchImpl);
  const baseUrl = resolveApiBaseUrl(params.apiBaseUrl);
  const timeoutMs = params.timeoutMs ?? GEMINI_CONFIG.GENERATION_TIMEOUT_MS;
  const count =
    typeof params.count === 'number' && Number.isInteger(params.count) && params.count >= 1
      ? params.count
      : GEMINI_CONFIG.MISSION_CANDIDATE_COUNT;
  const url = `${baseUrl}/v1beta/models/${GEMINI_CONFIG.GENERATION_MODEL}:generateContent`;

  const requestBody = {
    systemInstruction: {
      parts: [{ text: buildGenerationSystemInstruction(count) }],
    },
    contents: [
      {
        role: 'user',
        parts: [{ text: buildGenerationUserPrompt(params, count) }],
      },
    ],
    generationConfig: {
      responseMimeType: 'application/json',
      responseSchema: buildMissionResponseSchema(count),
      thinkingConfig: {
        thinkingLevel: GEMINI_CONFIG.GENERATION_THINKING_LEVEL,
      },
      maxOutputTokens: GEMINI_CONFIG.GENERATION_MAX_OUTPUT_TOKENS,
    },
  };

  const response = await postGeminiJson<GeminiGenerateContentResponse>({
    url,
    apiKey: params.apiKey,
    body: requestBody,
    timeoutMs,
    fetchImpl,
  });

  if (!response.ok) {
    return response;
  }

  const parts = response.data.candidates?.[0]?.content?.parts;
  if (!Array.isArray(parts) || parts.length === 0) {
    return {
      ok: false,
      error: makeInvalidResponseError('후보 응답 없음'),
    };
  }

  // thinking 모델이 반환하는 내부 사고(thought: true) 파트는 제외하고 본문 텍스트만 결합한다.
  const combinedText = parts
    .filter(
      (part): part is { text: string; thought?: boolean } =>
        Boolean(part) && part.thought !== true && typeof part.text === 'string',
    )
    .map((part) => part.text)
    .join('')
    .trim();

  if (!combinedText) {
    return {
      ok: false,
      error: makeInvalidResponseError('텍스트 본문 없음'),
    };
  }

  let parsedPayload: unknown;
  try {
    parsedPayload = JSON.parse(stripOptionalJsonFence(combinedText));
  } catch {
    return {
      ok: false,
      error: makeInvalidResponseError('미션 JSON 파싱 실패'),
    };
  }

  const validated = validateMissionCandidates(parsedPayload, count, [
    ...params.completedMissions,
    ...(params.excludeMissions ?? []),
  ]);
  if (!validated.ok) {
    return {
      ok: false,
      error: makeInvalidResponseError(validated.reason),
    };
  }

  return {
    ok: true,
    candidates: validated.candidates,
  };
}

/**
 * Gemini Decisions API(gemini-decision-2)를 호출해 단일 미션 달성 여부를 판정한다.
 */
export async function evaluateMission(
  params: EvaluateMissionParams,
): Promise<EvaluateMissionResult> {
  const fetchImpl = resolveFetchImpl(params.fetchImpl);
  const baseUrl = resolveApiBaseUrl(params.apiBaseUrl);
  const timeoutMs = params.timeoutMs ?? GEMINI_CONFIG.DECISION_TIMEOUT_MS;
  const url = `${baseUrl}/v1beta/decisions`;

  if (exceedsEvaluationBudget(params.postBoundaryMessages)) {
    return { ok: false, error: makeInvalidResponseError('판정 문맥 전송 한도 초과') };
  }

  const built = buildDecisionRequest({
    mission: params.mission,
    postBoundaryMessages: params.postBoundaryMessages,
    hasCompletePostBoundaryContext: params.hasCompletePostBoundaryContext,
  });

  const requestBody = {
    model: GEMINI_CONFIG.DECISION_MODEL,
    input: built.input,
    questions: built.questions,
  };

  const response = await postGeminiJson<GeminiDecisionsResponse>({
    url,
    apiKey: params.apiKey,
    body: requestBody,
    timeoutMs,
    fetchImpl,
  });

  if (!response.ok) {
    return response;
  }

  const answers = response.data.answers;
  if (!answers || typeof answers !== 'object' || Array.isArray(answers)) {
    return {
      ok: false,
      error: makeInvalidResponseError('Decisions answers 누락'),
    };
  }

  const result = evaluateDecisionScores({
    roomId: params.roomId,
    missionId: params.mission.id,
    messageId: params.targetMessage.id,
    messageVersion: params.targetMessage.version,
    answers,
    questionMeta: built.questionMeta,
    hasCompletePostBoundaryContext: params.hasCompletePostBoundaryContext,
  });

  return {
    ok: true,
    result,
  };
}

/**
 * Gemini Decisions API(gemini-decision-2)를 미션별 독립 요청으로 병렬 호출(`Promise.all`)해
 * 동시에 진행 중인 활성 미션들을 판정한다.
 * 각 미션은 `contextByMissionId`에 따라 자신의 경계 이후 대화 구간만 물리적으로 분리해 전달받는다.
 */
export async function evaluateMissions(
  params: EvaluateMissionsParams,
): Promise<EvaluateMissionsResult> {
  if (params.missions.length === 0) {
    return {
      ok: true,
      result: {
        roomId: params.roomId,
        messageId: params.targetMessage.id,
        messageVersion: params.targetMessage.version,
        results: [],
        evaluatedAt: Date.now(),
      },
    };
  }

  const prepared = params.missions.map((mission) => {
    const ctx = params.contextByMissionId?.[mission.id];
    const firstIdx =
      ctx && Number.isFinite(ctx.firstMessageNumber)
        ? Math.max(0, Math.floor(ctx.firstMessageNumber) - 1)
        : 0;
    const missionMessages = params.postBoundaryMessages.slice(firstIdx);
    const missionComplete =
      ctx?.complete ??
      (params.contextByMissionId ? false : params.hasCompletePostBoundaryContext);
    return { mission, missionMessages, missionComplete };
  });

  // 어느 미션이라도 전송 한도를 초과하면 부분 요청이 나가지 않도록 호출 전에 즉시 차단한다.
  if (prepared.some(({ missionMessages }) => exceedsEvaluationBudget(missionMessages))) {
    return { ok: false, error: makeInvalidResponseError('판정 문맥 전송 한도 초과') };
  }

  const settled = await Promise.all(
    prepared.map(({ mission, missionMessages, missionComplete }) =>
      evaluateMission({
        apiKey: params.apiKey,
        roomId: params.roomId,
        mission,
        targetMessage: params.targetMessage,
        postBoundaryMessages: missionMessages,
        hasCompletePostBoundaryContext: missionComplete,
        fetchImpl: params.fetchImpl,
        apiBaseUrl: params.apiBaseUrl,
        timeoutMs: params.timeoutMs,
      }),
    ),
  );

  const failures = settled.filter((res): res is { ok: false; error: AppError } => !res.ok);
  if (failures.length > 0) {
    // 키 오류 등 재시도 불가·설정 필요 오류를 일시적 재시도 가능 오류보다 우선 반환한다.
    const fatalFailure = failures.find(
      ({ error }) => !error.retryable || error.requiresSettings,
    );
    return { ok: false, error: (fatalFailure ?? failures[0]!).error };
  }

  const results = settled.map((res) => {
    const evaluation = (res as { ok: true; result: EvaluationResult }).result;
    return {
      missionId: evaluation.missionId,
      verdict: evaluation.verdict,
      scores: evaluation.scores,
      reason: evaluation.reason,
    };
  });

  return {
    ok: true,
    result: {
      roomId: params.roomId,
      messageId: params.targetMessage.id,
      messageVersion: params.targetMessage.version,
      results,
      evaluatedAt: Date.now(),
    },
  };
}

function exceedsEvaluationBudget(messages: EvaluationMessage[]): boolean {
  return messages.length > GEMINI_CONFIG.MAX_EVALUATION_CONTEXT_MESSAGES ||
    messages.reduce((sum, msg) => sum + msg.text.length, 0) > GEMINI_CONFIG.MAX_EVALUATION_CONTEXT_CHARS;
}
