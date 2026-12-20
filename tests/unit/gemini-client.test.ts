import { describe, expect, it, vi } from 'vitest';
import {
  evaluateMission,
  evaluateMissions,
  generateMissions,
  mapHttpError,
} from '../../src/background/geminiClient';
import { GEMINI_CONFIG } from '../../src/shared/config';
import type { ActiveMission, RoomMissionItem } from '../../src/shared/types';

const TEST_API_KEY = 'AIzaSyFakeTestKeyForUnitTestsOnly0000';
const TEST_BASE_URL = 'https://mock-gemini.example.test';

const VALID_THREE_MISSIONS = {
  missions: [
    {
      description: '내가 먼저 만나자고 하지 않고 상대가 주말에 단둘이 만나자고 제안하게 하세요.',
      successCriteria: ['캐릭터가 이번 답변에서 사용자와 주말에 단둘이 만나자고 제안했다.'],
      failureCriteria: ['사용자가 이번 약속을 먼저 제안했다.'],
      invalidCriteria: ['사용자가 제안을 직접 지시했거나 캐릭터의 행동을 대신 서술했다.'],
      hint: '주말에 일정이 비었다는 이야기만 살짝 꺼내 보세요.',
    },
    {
      description: '무뚝뚝한 캐릭터가 진심으로 소리 내어 웃게 만들어 보세요.',
      successCriteria: ['캐릭터가 이번 답변에서 실제로 소리 내어 웃는 반응을 보였다.'],
      failureCriteria: [],
      invalidCriteria: ['사용자가 캐릭터에게 웃으라고 직접 지시하거나 웃는 행동을 대신 서술했다.'],
      hint: '의외의 허당기 있는 에피소드를 가볍게 꺼내 보세요.',
    },
    {
      description: '캐릭터가 자신의 어린 시절 추억을 자발적으로 들려주게 하세요.',
      successCriteria: ['캐릭터가 이번 답변에서 구체적인 어린 시절의 추억을 이야기했다.'],
      failureCriteria: [],
      invalidCriteria: ['사용자가 캐릭터의 과거 기억을 임의로 지어내어 대신 서술했다.'],
      hint: '비 오는 날이나 오래된 물건처럼 기억을 떠올릴 만한 소재를 던져 보세요.',
    },
  ],
};

function makeRoomMissionItem(overrides: Partial<RoomMissionItem> = {}): RoomMissionItem {
  return {
    id: 'mission-weekend-1',
    roomId: 'room-abc',
    characterName: '서하',
    description: '내가 먼저 만나자고 하지 않고 상대가 주말에 단둘이 만나자고 제안하게 하세요.',
    successCriteria: ['캐릭터가 이번 답변에서 사용자와 주말에 단둘이 만나자고 제안했다.'],
    failureCriteria: ['사용자가 이번 약속을 먼저 제안했다.'],
    invalidCriteria: ['사용자가 제안을 직접 지시했거나 캐릭터의 행동을 대신 서술했다.'],
    hint: '주말에 일정이 비었다는 이야기만 살짝 꺼내 보세요.',
    boundaryMessageId: 'msg-0',
    boundaryIndex: 0,
    startedAt: 1_700_000_000_000,
    status: 'active',
    hintRevealed: false,
    lastVerdict: null,
    resolvedMessageId: null,
    resolvedMessageVersion: 0,
    achievementId: null,
    elapsedTurns: 0,
    ...overrides,
  };
}

const SAMPLE_MISSION: ActiveMission = makeRoomMissionItem();

const SAMPLE_THREE_MISSIONS: RoomMissionItem[] = [
  makeRoomMissionItem({
    id: 'mission-weekend-1',
    description: '내가 먼저 만나자고 하지 않고 상대가 주말에 단둘이 만나자고 제안하게 하세요.',
    successCriteria: ['캐릭터가 이번 답변에서 사용자와 주말에 단둘이 만나자고 제안했다.'],
    failureCriteria: ['사용자가 이번 약속을 먼저 제안했다.'],
    invalidCriteria: ['사용자가 제안을 직접 지시했거나 캐릭터의 행동을 대신 서술했다.'],
  }),
  makeRoomMissionItem({
    id: 'mission-laugh-2',
    description: '무뚝뚝한 캐릭터가 진심으로 소리 내어 웃게 만들어 보세요.',
    successCriteria: ['캐릭터가 이번 답변에서 실제로 소리 내어 웃는 반응을 보였다.'],
    failureCriteria: [],
    invalidCriteria: ['사용자가 캐릭터에게 웃으라고 직접 지시하거나 웃는 행동을 대신 서술했다.'],
  }),
  makeRoomMissionItem({
    id: 'mission-secret-3',
    description: '내가 먼저 비밀을 캐묻지 않고 캐릭터가 스스로 비밀을 털어놓게 하세요.',
    successCriteria: ['캐릭터가 이번 답변에서 자신의 비밀을 자발적으로 털어놓았다.'],
    failureCriteria: ['사용자가 비밀을 말해 달라고 먼저 직접 요구했다.'],
    invalidCriteria: ['사용자가 캐릭터의 비밀을 임의로 대신 서술했다.'],
  }),
];

function makeJsonResponse(body: unknown, status = 200, headers?: Record<string, string>): Response {
  return new Response(typeof body === 'string' ? body : JSON.stringify(body), {
    status,
    headers: {
      'Content-Type': 'application/json',
      ...headers,
    },
  });
}

describe('geminiClient.generateMissions', () => {
  it('calls gemini-helium with x-goog-api-key header (no ?key=) and returns 3 valid candidates', async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValueOnce(
      makeJsonResponse({
        candidates: [
          {
            content: {
              parts: [{ text: JSON.stringify(VALID_THREE_MISSIONS) }],
            },
          },
        ],
      }),
    );

    const res = await generateMissions({
      apiKey: TEST_API_KEY,
      characterName: '서하',
      characterProfile: '무뚝뚝하지만 속정이 깊은 카페 사장',
      recentMessages: [
        { role: 'character', speakerName: '서하', text: '어서 와. 오늘은 평소보다 일찍 왔네.' },
        { role: 'user', text: '비가 좀 와서 빨리 들어왔어요.' },
      ],
      completedMissions: ['첫 커피 추천 받기'],
      fetchImpl: fetchMock,
      apiBaseUrl: TEST_BASE_URL,
    });

    expect(res.ok).toBe(true);
    if (!res.ok) return;

    expect(res.candidates).toHaveLength(3);
    expect(res.candidates.map((c) => c.description)).toEqual([
      '내가 먼저 만나자고 하지 않고 상대가 주말에 단둘이 만나자고 제안하게 하세요.',
      '무뚝뚝한 캐릭터가 진심으로 소리 내어 웃게 만들어 보세요.',
      '캐릭터가 자신의 어린 시절 추억을 자발적으로 들려주게 하세요.',
    ]);
    expect(res.candidates.every((c) => c.id.length > 0)).toBe(true);
  });

  it('supports single-mission regeneration (count: 1) with excludeMissions in prompt and schema', async () => {
    const singlePayload = {
      missions: [VALID_THREE_MISSIONS.missions[0]],
    };
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValueOnce(
      makeJsonResponse({
        candidates: [
          {
            content: {
              parts: [{ text: JSON.stringify(singlePayload) }],
            },
          },
        ],
      }),
    );

    const res = await generateMissions({
      apiKey: TEST_API_KEY,
      characterName: '서하',
      recentMessages: [{ role: 'character', speakerName: '서하', text: '오늘 커피 어때?' }],
      completedMissions: [],
      count: 1,
      excludeMissions: ['기존 미션 A', '교체할 미션 B'],
      fetchImpl: fetchMock,
      apiBaseUrl: TEST_BASE_URL,
    });

    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.candidates).toHaveLength(1);

    const parsedBody = JSON.parse(String(fetchMock.mock.calls[0]?.[1]?.body)) as {
      contents: Array<{ parts: Array<{ text: string }> }>;
      generationConfig: {
        responseSchema: {
          properties: { missions: { minItems: number; maxItems: number } };
        };
      };
    };
    expect(parsedBody.generationConfig.responseSchema.properties.missions.minItems).toBe(1);
    expect(parsedBody.generationConfig.responseSchema.properties.missions.maxItems).toBe(1);
    const userPrompt = parsedBody.contents[0]?.parts[0]?.text ?? '';
    expect(userPrompt).toContain('기존 미션 A');
    expect(userPrompt).toContain('교체할 미션 B');
    expect(userPrompt).toContain('정확히 1개');
  });

  it('verifies headers and schema details on default 3-mission generation', async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValueOnce(
      makeJsonResponse({
        candidates: [
          {
            content: {
              parts: [{ text: JSON.stringify(VALID_THREE_MISSIONS) }],
            },
          },
        ],
      }),
    );

    await generateMissions({
      apiKey: TEST_API_KEY,
      characterName: '서하',
      characterProfile: '무뚝뚝하지만 속정이 깊은 카페 사장',
      recentMessages: [
        { role: 'character', speakerName: '서하', text: '어서 와. 오늘은 평소보다 일찍 왔네.' },
        { role: 'user', text: '비가 좀 와서 빨리 들어왔어요.' },
      ],
      completedMissions: ['첫 커피 추천 받기'],
      fetchImpl: fetchMock,
      apiBaseUrl: TEST_BASE_URL,
    });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [calledUrl, calledInit] = fetchMock.mock.calls[0]!;
    expect(String(calledUrl)).toBe(
      `${TEST_BASE_URL}/v1beta/models/${GEMINI_CONFIG.GENERATION_MODEL}:generateContent`,
    );
    expect(String(calledUrl)).not.toContain('key=');
    expect(calledInit?.method).toBe('POST');

    const headers = calledInit?.headers as Record<string, string>;
    expect(headers['x-goog-api-key']).toBe(TEST_API_KEY);

    const parsedBody = JSON.parse(String(calledInit?.body)) as {
      systemInstruction: {
        parts: Array<{ text: string }>;
      };
      generationConfig: {
        responseMimeType: string;
        responseSchema: unknown;
        thinkingConfig: { thinkingLevel: string };
        maxOutputTokens: number;
      };
    };
    const systemPrompt = parsedBody.systemInstruction.parts[0]?.text ?? '';
    expect(systemPrompt).toContain('동시에');
    expect(systemPrompt).not.toContain('하나를 선택');
    expect(parsedBody.generationConfig.responseMimeType).toBe('application/json');
    expect(parsedBody.generationConfig.responseSchema).toBeTruthy();
    expect(parsedBody.generationConfig.thinkingConfig.thinkingLevel).toBe(
      GEMINI_CONFIG.GENERATION_THINKING_LEVEL,
    );
    expect(parsedBody.generationConfig.maxOutputTokens).toBe(
      GEMINI_CONFIG.GENERATION_MAX_OUTPUT_TOKENS,
    );
  });

  it('filters out thought parts before parsing mission JSON', async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValueOnce(
      makeJsonResponse({
        candidates: [
          {
            content: {
              parts: [
                {
                  thought: true,
                  text: '내부 추론: {잘못된 JSON을 섞어 넣어도 무시되어야 함',
                },
                {
                  text: JSON.stringify(VALID_THREE_MISSIONS),
                },
              ],
            },
          },
        ],
      }),
    );

    const res = await generateMissions({
      apiKey: TEST_API_KEY,
      characterName: '서하',
      recentMessages: [],
      completedMissions: [],
      fetchImpl: fetchMock,
      apiBaseUrl: TEST_BASE_URL,
    });

    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.candidates).toHaveLength(3);
    }
  });

  it('returns INVALID_RESPONSE on malformed JSON text', async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValueOnce(
      makeJsonResponse({
        candidates: [
          {
            content: {
              parts: [{ text: '{ "missions": [broken json' }],
            },
          },
        ],
      }),
    );

    const res = await generateMissions({
      apiKey: TEST_API_KEY,
      characterName: '서하',
      recentMessages: [],
      completedMissions: [],
      fetchImpl: fetchMock,
      apiBaseUrl: TEST_BASE_URL,
    });

    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.error.code).toBe('INVALID_RESPONSE');
      expect(res.error.retryable).toBe(true);
    }
  });

  it('returns INVALID_RESPONSE when duplicate mission candidates are returned', async () => {
    const duplicatedPayload = {
      missions: [
        VALID_THREE_MISSIONS.missions[0],
        { ...VALID_THREE_MISSIONS.missions[0] },
        VALID_THREE_MISSIONS.missions[2],
      ],
    };

    const fetchMock = vi.fn<typeof fetch>().mockResolvedValueOnce(
      makeJsonResponse({
        candidates: [
          {
            content: {
              parts: [{ text: JSON.stringify(duplicatedPayload) }],
            },
          },
        ],
      }),
    );

    const res = await generateMissions({
      apiKey: TEST_API_KEY,
      characterName: '서하',
      recentMessages: [],
      completedMissions: [],
      fetchImpl: fetchMock,
      apiBaseUrl: TEST_BASE_URL,
    });

    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.error.code).toBe('INVALID_RESPONSE');
    }
  });

  it.each([
    { count: 1, excludeMissions: ['기존 미션', '도전 A'], completedMissions: [] },
    { count: 3, excludeMissions: undefined, completedMissions: ['도전 A'] },
  ])('rejects excluded or completed descriptions when generating $count mission(s)', async (options) => {
    const missions = VALID_THREE_MISSIONS.missions.slice(0, options.count);
    missions[options.count - 1] = { ...missions[options.count - 1]!, description: '  도전  a ' };
    const res = await generateMissions({
      apiKey: TEST_API_KEY,
      characterName: '서하',
      recentMessages: [],
      ...options,
      fetchImpl: async () => makeJsonResponse({
        candidates: [{ content: { parts: [{ text: JSON.stringify({ missions }) }] } }],
      }),
      apiBaseUrl: TEST_BASE_URL,
    });

    expect(res).toMatchObject({ ok: false, error: { code: 'INVALID_RESPONSE', retryable: true } });
  });

  it('maps 400 API_KEY_INVALID and 401 to INVALID_KEY without leaking API key', async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        makeJsonResponse(
          {
            error: {
              code: 400,
              message: `API key not valid. Please pass a valid API key. (${TEST_API_KEY})`,
              details: [{ reason: 'API_KEY_INVALID' }],
            },
          },
          400,
        ),
      )
      .mockResolvedValueOnce(makeJsonResponse({ error: { message: 'Unauthorized' } }, 401));

    const res400 = await generateMissions({
      apiKey: TEST_API_KEY,
      characterName: '서하',
      recentMessages: [],
      completedMissions: [],
      fetchImpl: fetchMock,
      apiBaseUrl: TEST_BASE_URL,
    });

    expect(res400.ok).toBe(false);
    if (!res400.ok) {
      expect(res400.error.code).toBe('INVALID_KEY');
      expect(res400.error.requiresSettings).toBe(true);
      expect(res400.error.retryable).toBe(false);
      expect(res400.error.message).not.toContain(TEST_API_KEY);
    }

    const res401 = await generateMissions({
      apiKey: TEST_API_KEY,
      characterName: '서하',
      recentMessages: [],
      completedMissions: [],
      fetchImpl: fetchMock,
      apiBaseUrl: TEST_BASE_URL,
    });

    expect(res401.ok).toBe(false);
    if (!res401.ok) {
      expect(res401.error.code).toBe('INVALID_KEY');
      expect(res401.error.requiresSettings).toBe(true);
      expect(res401.error.retryable).toBe(false);
    }
  });

  it('maps 429 with Retry-After header to RATE_LIMITED with retryAfterMs', async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValueOnce(
      makeJsonResponse({ error: { message: 'Resource exhausted' } }, 429, {
        'Retry-After': '15',
      }),
    );

    const res = await generateMissions({
      apiKey: TEST_API_KEY,
      characterName: '서하',
      recentMessages: [],
      completedMissions: [],
      fetchImpl: fetchMock,
      apiBaseUrl: TEST_BASE_URL,
    });

    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.error.code).toBe('RATE_LIMITED');
      expect(res.error.retryable).toBe(true);
      expect(res.error.retryAfterMs).toBe(15_000);
    }
  });

  it('maps request abort / timeout to TIMEOUT', async () => {
    const fetchMock = vi.fn<typeof fetch>().mockImplementationOnce((_input, init) => {
      return new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => {
          const abortErr = new Error('The operation was aborted');
          abortErr.name = 'AbortError';
          reject(abortErr);
        });
      });
    });

    const res = await generateMissions({
      apiKey: TEST_API_KEY,
      characterName: '서하',
      recentMessages: [],
      completedMissions: [],
      fetchImpl: fetchMock,
      apiBaseUrl: TEST_BASE_URL,
      timeoutMs: 25,
    });

    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.error.code).toBe('TIMEOUT');
      expect(res.error.retryable).toBe(true);
    }
  });
});

describe('geminiClient.evaluateMission', () => {
  it('calls POST /v1beta/decisions with model gemini-decision-2 and x-goog-api-key header (no ?key=) and maps verdicts', async () => {
    const scenarios: Array<{
      label: string;
      answers: Record<string, { noul: number }>;
      expectedVerdict: 'success' | 'failure' | 'invalid' | 'in_progress';
    }> = [
      {
        label: 'success',
        answers: {
          success_0: { noul: 0.96 },
          failure_0: { noul: 0.03 },
          invalid_0: { noul: 0.02 },
          invalid_proxy_narration: { noul: 0.01 },
        },
        expectedVerdict: 'success',
      },
      {
        label: 'failure',
        answers: {
          success_0: { noul: 0.95 },
          failure_0: { noul: 0.94 },
          invalid_0: { noul: 0.05 },
          invalid_proxy_narration: { noul: 0.04 },
        },
        expectedVerdict: 'failure',
      },
      {
        label: 'invalid',
        answers: {
          success_0: { noul: 0.97 },
          failure_0: { noul: 0.02 },
          invalid_0: { noul: 0.93 },
          invalid_proxy_narration: { noul: 0.91 },
        },
        expectedVerdict: 'invalid',
      },
      {
        label: 'in_progress',
        answers: {
          success_0: { noul: 0.62 },
          failure_0: { noul: 0.04 },
          invalid_0: { noul: 0.03 },
          invalid_proxy_narration: { noul: 0.02 },
        },
        expectedVerdict: 'in_progress',
      },
    ];

    for (const scenario of scenarios) {
      const fetchMock = vi.fn<typeof fetch>().mockResolvedValueOnce(
        makeJsonResponse({ answers: scenario.answers }),
      );

      const res = await evaluateMission({
        apiKey: TEST_API_KEY,
        roomId: 'room-abc',
        mission: SAMPLE_MISSION,
        targetMessage: {
          id: 'msg-2',
          version: 1,
          text: '이번 주말에 시간 비면 나랑 단둘이 전시회 보러 갈래?',
          speakerName: '서하',
        },
        postBoundaryMessages: [
          {
            id: 'msg-1',
            role: 'user',
            text: '이번 주말은 오랜만에 아무 약속도 없네요.',
            isTarget: false,
          },
          {
            id: 'msg-2',
            role: 'character',
            speakerName: '서하',
            text: '이번 주말에 시간 비면 나랑 단둘이 전시회 보러 갈래?',
            isTarget: true,
          },
        ],
        hasCompletePostBoundaryContext: true,
        fetchImpl: fetchMock,
        apiBaseUrl: TEST_BASE_URL,
      });

      expect(res.ok).toBe(true);
      if (!res.ok) continue;

      expect(res.result.verdict).toBe(scenario.expectedVerdict);
      expect(res.result.roomId).toBe('room-abc');
      expect(res.result.missionId).toBe(SAMPLE_MISSION.id);
      expect(res.result.messageId).toBe('msg-2');
      expect(res.result.messageVersion).toBe(1);

      expect(fetchMock).toHaveBeenCalledTimes(1);
      const [calledUrl, calledInit] = fetchMock.mock.calls[0]!;
      expect(String(calledUrl)).toBe(`${TEST_BASE_URL}/v1beta/decisions`);
      expect(String(calledUrl)).not.toContain('key=');
      expect(calledInit?.method).toBe('POST');

      const headers = calledInit?.headers as Record<string, string>;
      expect(headers['x-goog-api-key']).toBe(TEST_API_KEY);

      const body = JSON.parse(String(calledInit?.body)) as {
        model: string;
        input: string;
        questions: Record<string, unknown>;
      };
      expect(body.model).toBe(GEMINI_CONFIG.DECISION_MODEL);
      expect(body.model).toBe('gemini-decision-2');
      expect(body.input).toContain('이번 주말에 시간 비면');
      expect(Object.keys(body.questions)).toEqual(
        expect.arrayContaining(['success_0', 'failure_0', 'invalid_0', 'invalid_proxy_narration']),
      );
    }
  });

  it('returns INVALID_RESPONSE when Decisions API response omits answers', async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValueOnce(makeJsonResponse({}));

    const res = await evaluateMission({
      apiKey: TEST_API_KEY,
      roomId: 'room-abc',
      mission: SAMPLE_MISSION,
      targetMessage: { id: 'msg-2', version: 1 },
      postBoundaryMessages: [
        { id: 'msg-2', role: 'character', speakerName: '서하', text: '안녕', isTarget: true },
      ],
      hasCompletePostBoundaryContext: true,
      fetchImpl: fetchMock,
      apiBaseUrl: TEST_BASE_URL,
    });

    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.error.code).toBe('INVALID_RESPONSE');
    }
  });
});

describe('geminiClient.evaluateMissions', () => {
  it('fires 3 parallel POST /v1beta/decisions calls (1 per mission) with standard keys, x-goog-api-key header, and preserves mission order', async () => {
    let inFlightCount = 0;
    let maxConcurrent = 0;
    const releaseResolvers: Array<() => void> = [];

    const fetchMock = vi.fn<typeof fetch>().mockImplementation(async (_url, init) => {
      inFlightCount += 1;
      maxConcurrent = Math.max(maxConcurrent, inFlightCount);

      const body = JSON.parse(String(init?.body)) as {
        model: string;
        input: string;
        questions: Record<string, unknown>;
      };

      // 세 요청이 모두 동시에 시작된 뒤 응답을 반환해 병렬 실행을 검증한다.
      await new Promise<void>((resolve) => {
        releaseResolvers.push(resolve);
        if (releaseResolvers.length === 3) {
          releaseResolvers.forEach((fn) => fn());
        }
      });
      inFlightCount -= 1;

      const answers: Record<string, { noul: number }> = {};
      const isWeekend = body.input.includes(SAMPLE_THREE_MISSIONS[0]!.description);
      const isLaugh = body.input.includes(SAMPLE_THREE_MISSIONS[1]!.description);
      const isSecret = body.input.includes(SAMPLE_THREE_MISSIONS[2]!.description);

      for (const key of Object.keys(body.questions)) {
        if (isWeekend) {
          answers[key] = key.startsWith('success_') ? { noul: 0.96 } : { noul: 0.02 };
        } else if (isLaugh) {
          answers[key] = key.startsWith('success_') ? { noul: 0.42 } : { noul: 0.03 };
        } else if (isSecret) {
          answers[key] = key.startsWith('failure_')
            ? { noul: 0.95 }
            : key.startsWith('success_')
              ? { noul: 0.15 }
              : { noul: 0.02 };
        } else {
          answers[key] = { noul: 0.01 };
        }
      }

      return makeJsonResponse({ answers });
    });

    const res = await evaluateMissions({
      apiKey: TEST_API_KEY,
      roomId: 'room-abc',
      missions: SAMPLE_THREE_MISSIONS,
      targetMessage: {
        id: 'msg-2',
        version: 1,
        text: '이번 주말에 시간 비면 나랑 단둘이 전시회 보러 갈래? 비밀 얘기는 나중에 하자.',
        speakerName: '서하',
      },
      postBoundaryMessages: [
        {
          id: 'msg-1',
          role: 'user',
          text: '이번 주말은 아무 약속도 없어요. 그리고 서하 씨 비밀 좀 먼저 말해 주세요!',
          isTarget: false,
        },
        {
          id: 'msg-2',
          role: 'character',
          speakerName: '서하',
          text: '이번 주말에 시간 비면 나랑 단둘이 전시회 보러 갈래? 비밀 얘기는 나중에 하자.',
          isTarget: true,
        },
      ],
      hasCompletePostBoundaryContext: true,
      fetchImpl: fetchMock,
      apiBaseUrl: TEST_BASE_URL,
    });

    expect(res.ok).toBe(true);
    if (!res.ok) return;

    // 3개 미션이 미션당 1회씩 총 3회 병렬 호출되어야 한다.
    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(maxConcurrent).toBe(3);

    for (let i = 0; i < 3; i += 1) {
      const [calledUrl, calledInit] = fetchMock.mock.calls[i]!;
      expect(String(calledUrl)).toBe(`${TEST_BASE_URL}/v1beta/decisions`);
      expect(String(calledUrl)).not.toContain('key=');
      expect(calledInit?.method).toBe('POST');

      const headers = calledInit?.headers as Record<string, string>;
      expect(headers['x-goog-api-key']).toBe(TEST_API_KEY);

      const body = JSON.parse(String(calledInit?.body)) as {
        model: string;
        input: string;
        questions: Record<string, unknown>;
      };
      expect(body.model).toBe(GEMINI_CONFIG.DECISION_MODEL);
      expect(body.model).toBe('gemini-decision-2');

      const questionKeys = Object.keys(body.questions);
      expect(questionKeys).toContain('success_0');
      expect(questionKeys).toContain('invalid_0');
      expect(questionKeys).toContain('invalid_proxy_narration');
      expect(questionKeys.some((key) => /^m\d+__/.test(key))).toBe(false);
    }

    // 금지 조건 유무에 따른 미션별 질문 구성 확인
    const m0Body = JSON.parse(String(fetchMock.mock.calls[0]?.[1]?.body)) as {
      questions: Record<string, unknown>;
    };
    const m1Body = JSON.parse(String(fetchMock.mock.calls[1]?.[1]?.body)) as {
      questions: Record<string, unknown>;
    };
    const m2Body = JSON.parse(String(fetchMock.mock.calls[2]?.[1]?.body)) as {
      questions: Record<string, unknown>;
    };
    expect(Object.keys(m0Body.questions)).toEqual([
      'success_0',
      'failure_0',
      'invalid_0',
      'invalid_proxy_narration',
    ]);
    expect(Object.keys(m1Body.questions)).toEqual([
      'success_0',
      'invalid_0',
      'invalid_proxy_narration',
    ]);
    expect(Object.keys(m2Body.questions)).toEqual([
      'success_0',
      'failure_0',
      'invalid_0',
      'invalid_proxy_narration',
    ]);

    expect(res.result.roomId).toBe('room-abc');
    expect(res.result.messageId).toBe('msg-2');
    expect(res.result.messageVersion).toBe(1);
    expect(res.result.results.map((item) => item.missionId)).toEqual([
      'mission-weekend-1',
      'mission-laugh-2',
      'mission-secret-3',
    ]);
    expect(res.result.results.map((item) => item.verdict)).toEqual([
      'success',
      'in_progress',
      'failure',
    ]);
  });

  it('physically slices postBoundaryMessages per mission using contextByMissionId.firstMessageNumber', async () => {
    const capturedInputs: string[] = [];
    const fetchMock = vi.fn<typeof fetch>().mockImplementation(async (_url, init) => {
      const body = JSON.parse(String(init?.body)) as {
        input: string;
        questions: Record<string, unknown>;
      };
      capturedInputs.push(body.input);

      const answers: Record<string, { noul: number }> = {};
      for (const key of Object.keys(body.questions)) {
        answers[key] = key.startsWith('success_') ? { noul: 0.96 } : { noul: 0.02 };
      }
      return makeJsonResponse({ answers });
    });

    const olderMission = SAMPLE_THREE_MISSIONS[0]!;
    const regeneratedMission = SAMPLE_THREE_MISSIONS[1]!;

    const res = await evaluateMissions({
      apiKey: TEST_API_KEY,
      roomId: 'room-abc',
      missions: [olderMission, regeneratedMission],
      targetMessage: { id: 'msg-4', version: 1 },
      postBoundaryMessages: [
        { id: 'msg-1', role: 'user', text: '재생성 이전 사용자 발화(격리 대상)', isTarget: false },
        { id: 'msg-2', role: 'character', speakerName: '서하', text: '재생성 이전 캐릭터 답변(격리 대상)', isTarget: false },
        { id: 'msg-3', role: 'user', text: '재생성 이후 사용자 질문', isTarget: false },
        { id: 'msg-4', role: 'character', speakerName: '서하', text: '재생성 이후 최신 답변', isTarget: true },
      ],
      hasCompletePostBoundaryContext: true,
      contextByMissionId: {
        [olderMission.id]: { firstMessageNumber: 1, complete: true },
        [regeneratedMission.id]: { firstMessageNumber: 3, complete: true },
      },
      fetchImpl: fetchMock,
      apiBaseUrl: TEST_BASE_URL,
    });

    expect(res.ok).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(2);

    // 기존 미션(firstMessageNumber: 1)은 전체 4개 메시지를 모두 전달받는다.
    expect(capturedInputs[0]).toContain('재생성 이전 사용자 발화(격리 대상)');
    expect(capturedInputs[0]).toContain('재생성 이전 캐릭터 답변(격리 대상)');
    expect(capturedInputs[0]).toContain('재생성 이후 사용자 질문');
    expect(capturedInputs[0]).toContain('재생성 이후 최신 답변');

    // 교체된 미션(firstMessageNumber: 3)의 요청 본문에는 이전 메시지가 물리적으로 포함되지 않는다.
    expect(capturedInputs[1]).not.toContain('재생성 이전 사용자 발화(격리 대상)');
    expect(capturedInputs[1]).not.toContain('재생성 이전 캐릭터 답변(격리 대상)');
    expect(capturedInputs[1]).toContain('재생성 이후 사용자 질문');
    expect(capturedInputs[1]).toContain('재생성 이후 최신 답변');
  });

  it('respects per-mission contextByMissionId.complete independently across parallel calls', async () => {
    const fetchMock = vi.fn<typeof fetch>().mockImplementation(async (_url, init) => {
      const body = JSON.parse(String(init?.body)) as {
        questions: Record<string, unknown>;
      };
      const answers: Record<string, { noul: number }> = {};
      for (const key of Object.keys(body.questions)) {
        answers[key] = key.startsWith('success_') ? { noul: 0.98 } : { noul: 0.01 };
      }
      return makeJsonResponse({ answers });
    });

    const res = await evaluateMissions({
      apiKey: TEST_API_KEY,
      roomId: 'room-abc',
      missions: [SAMPLE_THREE_MISSIONS[0]!, SAMPLE_THREE_MISSIONS[2]!],
      targetMessage: { id: 'msg-50', version: 1 },
      postBoundaryMessages: [
        { id: 'msg-49', role: 'user', text: '이번 주말 뭐해?', isTarget: false },
        { id: 'msg-50', role: 'character', speakerName: '서하', text: '우리 주말에 둘이 만나자. 어릴 때 얘기도 해줄게.', isTarget: true },
      ],
      hasCompletePostBoundaryContext: false,
      contextByMissionId: {
        [SAMPLE_THREE_MISSIONS[0]!.id]: { firstMessageNumber: 1, complete: true },
        [SAMPLE_THREE_MISSIONS[2]!.id]: { firstMessageNumber: 1, complete: false },
      },
      fetchImpl: fetchMock,
      apiBaseUrl: TEST_BASE_URL,
    });

    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(res.result.results[0]?.verdict).toBe('success');
    expect(res.result.results[1]?.verdict).toBe('in_progress');
  });

  it('returns error when 1 of 3 parallel calls fails with 429 RATE_LIMITED', async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        makeJsonResponse({
          answers: {
            success_0: { noul: 0.96 },
            failure_0: { noul: 0.02 },
            invalid_0: { noul: 0.01 },
            invalid_proxy_narration: { noul: 0.01 },
          },
        }),
      )
      .mockResolvedValueOnce(
        makeJsonResponse({ error: { message: 'Resource exhausted' } }, 429, {
          'Retry-After': '10',
        }),
      )
      .mockResolvedValueOnce(
        makeJsonResponse({
          answers: {
            success_0: { noul: 0.2 },
            failure_0: { noul: 0.02 },
            invalid_0: { noul: 0.01 },
            invalid_proxy_narration: { noul: 0.01 },
          },
        }),
      );

    const res = await evaluateMissions({
      apiKey: TEST_API_KEY,
      roomId: 'room-abc',
      missions: SAMPLE_THREE_MISSIONS,
      targetMessage: { id: 'msg-2', version: 1 },
      postBoundaryMessages: [
        { id: 'msg-2', role: 'character', speakerName: '서하', text: '안녕', isTarget: true },
      ],
      hasCompletePostBoundaryContext: true,
      fetchImpl: fetchMock,
      apiBaseUrl: TEST_BASE_URL,
    });

    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.error.code).toBe('RATE_LIMITED');
      expect(res.error.retryable).toBe(true);
      expect(res.error.retryAfterMs).toBe(10_000);
    }
  });

  it('prioritizes non-retryable INVALID_KEY over earlier retryable errors in parallel failures', async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(makeJsonResponse({ error: { message: 'Too many requests' } }, 429))
      .mockResolvedValueOnce(
        makeJsonResponse({
          answers: {
            success_0: { noul: 0.2 },
            invalid_0: { noul: 0.01 },
            invalid_proxy_narration: { noul: 0.01 },
          },
        }),
      )
      .mockResolvedValueOnce(makeJsonResponse({ error: { message: 'Unauthorized' } }, 401));

    const res = await evaluateMissions({
      apiKey: TEST_API_KEY,
      roomId: 'room-abc',
      missions: SAMPLE_THREE_MISSIONS,
      targetMessage: { id: 'msg-2', version: 1 },
      postBoundaryMessages: [
        { id: 'msg-2', role: 'character', speakerName: '서하', text: '안녕', isTarget: true },
      ],
      hasCompletePostBoundaryContext: true,
      fetchImpl: fetchMock,
      apiBaseUrl: TEST_BASE_URL,
    });

    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.error.code).toBe('INVALID_KEY');
      expect(res.error.retryable).toBe(false);
      expect(res.error.requiresSettings).toBe(true);
    }
  });

  it('rejects oversized payloads before ANY fetch call is fired', async () => {
    const fetchMock = vi.fn<typeof fetch>();
    const totalMessages = GEMINI_CONFIG.MAX_EVALUATION_CONTEXT_MESSAGES + 4;
    const manyMessages = Array.from({ length: totalMessages }, (_, idx) => ({
      id: `msg-${idx + 1}`,
      role: (idx % 2 === 0 ? 'user' : 'character') as 'user' | 'character',
      speakerName: idx % 2 === 0 ? undefined : '서하',
      text: `메시지 본문 #${idx + 1}`,
      isTarget: idx === totalMessages - 1,
    }));

    // 미션 0은 슬라이스 후 2개라 한도 이내지만, 미션 1이 44개로 한도를 초과하므로 어떤 fetch도 호출되지 않아야 한다.
    const res = await evaluateMissions({
      apiKey: TEST_API_KEY,
      roomId: 'room-abc',
      missions: [SAMPLE_THREE_MISSIONS[0]!, SAMPLE_THREE_MISSIONS[1]!],
      targetMessage: { id: `msg-${totalMessages}`, version: 1 },
      postBoundaryMessages: manyMessages,
      hasCompletePostBoundaryContext: true,
      contextByMissionId: {
        [SAMPLE_THREE_MISSIONS[0]!.id]: { firstMessageNumber: totalMessages - 1, complete: true },
        [SAMPLE_THREE_MISSIONS[1]!.id]: { firstMessageNumber: 1, complete: true },
      },
      fetchImpl: fetchMock,
      apiBaseUrl: TEST_BASE_URL,
    });

    expect(res.ok).toBe(false);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('rejects a single over-budget reply before any Decisions request', async () => {
    const fetchMock = vi.fn<typeof fetch>();
    const res = await evaluateMissions({
      apiKey: TEST_API_KEY,
      roomId: 'room-abc',
      missions: SAMPLE_THREE_MISSIONS,
      targetMessage: { id: 'huge', version: 1 },
      postBoundaryMessages: [
        { id: 'huge', role: 'character', text: '가'.repeat(49_801), isTarget: true },
      ],
      hasCompletePostBoundaryContext: true,
      fetchImpl: fetchMock,
      apiBaseUrl: TEST_BASE_URL,
    });
    expect(res.ok).toBe(false);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('returns empty results without calling fetch when missions list is empty', async () => {
    const fetchMock = vi.fn<typeof fetch>();

    const res = await evaluateMissions({
      apiKey: TEST_API_KEY,
      roomId: 'room-abc',
      missions: [],
      targetMessage: { id: 'msg-2', version: 1 },
      postBoundaryMessages: [],
      hasCompletePostBoundaryContext: true,
      fetchImpl: fetchMock,
      apiBaseUrl: TEST_BASE_URL,
    });

    expect(fetchMock).not.toHaveBeenCalled();
    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.result.results).toEqual([]);
    }
  });

  it('returns INVALID_RESPONSE when any Decisions API response omits answers', async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        makeJsonResponse({
          answers: {
            success_0: { noul: 0.96 },
            failure_0: { noul: 0.01 },
            invalid_0: { noul: 0.01 },
            invalid_proxy_narration: { noul: 0.01 },
          },
        }),
      )
      .mockResolvedValueOnce(makeJsonResponse({}))
      .mockResolvedValueOnce(
        makeJsonResponse({
          answers: {
            success_0: { noul: 0.1 },
            failure_0: { noul: 0.01 },
            invalid_0: { noul: 0.01 },
            invalid_proxy_narration: { noul: 0.01 },
          },
        }),
      );

    const res = await evaluateMissions({
      apiKey: TEST_API_KEY,
      roomId: 'room-abc',
      missions: SAMPLE_THREE_MISSIONS,
      targetMessage: { id: 'msg-2', version: 1 },
      postBoundaryMessages: [
        { id: 'msg-2', role: 'character', speakerName: '서하', text: '안녕', isTarget: true },
      ],
      hasCompletePostBoundaryContext: true,
      fetchImpl: fetchMock,
      apiBaseUrl: TEST_BASE_URL,
    });

    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.error.code).toBe('INVALID_RESPONSE');
    }
  });
});

describe('geminiClient.mapHttpError', () => {
  it('maps 503 to retryable NETWORK_ERROR', () => {
    const err = mapHttpError(503, 'Service Unavailable');
    expect(err.code).toBe('NETWORK_ERROR');
    expect(err.retryable).toBe(true);
  });

  it('maps 403 to non-retryable INVALID_KEY requiring settings', () => {
    const err = mapHttpError(403, 'Forbidden');
    expect(err.code).toBe('INVALID_KEY');
    expect(err.retryable).toBe(false);
    expect(err.requiresSettings).toBe(true);
  });

  it('does not trigger Chrome WorkerGlobalScope Illegal invocation when calling fetch', async () => {
    const strictFetch = function (this: unknown) {
      if (this !== undefined && this !== globalThis) {
        throw new TypeError("Failed to execute 'fetch' on 'WorkerGlobalScope': Illegal invocation");
      }
      return Promise.resolve(makeJsonResponse({ answers: { success_0: { noul: 0.02 } } }));
    } as unknown as typeof fetch;

    const res = await evaluateMission({
      apiKey: TEST_API_KEY,
      roomId: 'room-strict',
      mission: SAMPLE_MISSION,
      targetMessage: { id: 'msg-1', version: 1 },
      postBoundaryMessages: [{ id: 'msg-1', role: 'character', text: '안녕', isTarget: true }],
      hasCompletePostBoundaryContext: true,
      fetchImpl: strictFetch,
      apiBaseUrl: TEST_BASE_URL,
    });

    expect(res.ok).toBe(true);
  });

  it('rejects API keys containing whitespace or non-ASCII characters as INVALID_KEY without calling fetch', async () => {
    const fetchMock = vi.fn<typeof fetch>();
    const res = await generateMissions({
      apiKey: 'AIzaSy 잘못된키',
      characterName: '서하',
      recentMessages: [],
      completedMissions: [],
      fetchImpl: fetchMock,
      apiBaseUrl: TEST_BASE_URL,
    });

    expect(fetchMock).not.toHaveBeenCalled();
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.error.code).toBe('INVALID_KEY');
      expect(res.error.requiresSettings).toBe(true);
    }
  });
});
