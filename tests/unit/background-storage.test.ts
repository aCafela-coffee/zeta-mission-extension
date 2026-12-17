import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  buildEvaluationDedupeKey,
  isTrustedExtensionSender,
} from '../../entrypoints/background';
import {
  clearSessionApiKey,
  deleteAchievement,
  getAchievementsData,
  getSessionApiKey,
  hasSessionApiKey,
  invalidateAchievementByMessage,
  saveAchievement,
  setSessionApiKey,
} from '../../src/background/storage';
import { STORAGE_KEYS } from '../../src/shared/config';
import type { ExtensionRequest } from '../../src/shared/protocol';
import type { AchievementRecord, RoomMissionItem } from '../../src/shared/types';

function createMemoryStorageArea() {
  const store = new Map<string, unknown>();

  return {
    store,
    async get(keys?: string | string[] | Record<string, unknown> | null) {
      if (keys == null) {
        return Object.fromEntries(store.entries());
      }
      if (typeof keys === 'string') {
        return store.has(keys) ? { [keys]: store.get(keys) } : {};
      }
      if (Array.isArray(keys)) {
        const result: Record<string, unknown> = {};
        for (const key of keys) {
          if (store.has(key)) {
            result[key] = store.get(key);
          }
        }
        return result;
      }
      const result: Record<string, unknown> = {};
      for (const [key, fallback] of Object.entries(keys)) {
        result[key] = store.has(key) ? store.get(key) : fallback;
      }
      return result;
    },
    async set(items: Record<string, unknown>) {
      for (const [key, value] of Object.entries(items)) {
        store.set(key, structuredClone(value));
      }
    },
    async remove(keys: string | string[]) {
      const list = Array.isArray(keys) ? keys : [keys];
      for (const key of list) {
        store.delete(key);
      }
    },
    async clear() {
      store.clear();
    },
  };
}

function makeAchievement(overrides: Partial<AchievementRecord> = {}): AchievementRecord {
  return {
    id: 'ach-1',
    roomId: 'room-1',
    missionId: 'mission-1',
    missionDescription: '상대가 주말에 만나자고 제안하게 하세요.',
    characterName: '서하',
    achievedReply: '이번 주말에 같이 전시회 보러 갈래?',
    messageId: 'msg-c1',
    messageVersion: 1,
    achievedAt: 1_700_000_000_000,
    turnsTaken: 2,
    ...overrides,
  };
}

function makeRoomMission(overrides: Partial<RoomMissionItem> = {}): RoomMissionItem {
  return {
    id: 'mission-1',
    roomId: 'room-1',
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

const SAMPLE_MISSION_1: RoomMissionItem = makeRoomMission({ id: 'mission-1' });
const SAMPLE_MISSION_2: RoomMissionItem = makeRoomMission({
  id: 'mission-2',
  description: '무뚝뚝한 캐릭터가 소리 내어 웃게 만들어 보세요.',
});
const SAMPLE_MISSION_3: RoomMissionItem = makeRoomMission({
  id: 'mission-3',
  description: '캐릭터가 어린 시절 추억을 들려주게 하세요.',
});

describe('background/storage', () => {
  let sessionArea: ReturnType<typeof createMemoryStorageArea>;
  let localArea: ReturnType<typeof createMemoryStorageArea>;
  const originalChrome = globalThis.chrome;

  beforeEach(() => {
    sessionArea = createMemoryStorageArea();
    localArea = createMemoryStorageArea();
    (globalThis as { chrome?: unknown }).chrome = {
      storage: {
        session: sessionArea,
        local: localArea,
      },
    };
  });

  afterEach(() => {
    if (originalChrome === undefined) {
      delete (globalThis as { chrome?: unknown }).chrome;
    } else {
      (globalThis as { chrome?: unknown }).chrome = originalChrome;
    }
  });

  it('stores API key strictly in chrome.storage.session (never local) and supports clear', async () => {
    expect(await hasSessionApiKey()).toBe(false);
    expect(await getSessionApiKey()).toBeNull();

    await setSessionApiKey('  AIzaSyFakeSessionOnlyKey123  ');

    expect(await hasSessionApiKey()).toBe(true);
    expect(await getSessionApiKey()).toBe('AIzaSyFakeSessionOnlyKey123');
    expect(sessionArea.store.get(STORAGE_KEYS.SESSION_API_KEY)).toBe('AIzaSyFakeSessionOnlyKey123');
    expect(localArea.store.size).toBe(0);
    expect(localArea.store.has(STORAGE_KEYS.SESSION_API_KEY)).toBe(false);

    await clearSessionApiKey();

    expect(await hasSessionApiKey()).toBe(false);
    expect(await getSessionApiKey()).toBeNull();
    expect(sessionArea.store.has(STORAGE_KEYS.SESSION_API_KEY)).toBe(false);
  });

  it('deduplicates achievements by id and by (roomId, missionId)', async () => {
    const first = makeAchievement({ id: 'ach-1', roomId: 'room-1', missionId: 'mission-1' });
    await saveAchievement(first);

    // 동일 ID 재저장 시도
    await saveAchievement(makeAchievement({ id: 'ach-1', achievedReply: '중복 ID' }));
    // 동일 (roomId, missionId) 다른 ID 재저장 시도
    await saveAchievement(
      makeAchievement({
        id: 'ach-duplicate-mission',
        roomId: 'room-1',
        missionId: 'mission-1',
        achievedReply: '같은 미션 중복 기록',
      }),
    );
    // 다른 미션은 정상 저장
    await saveAchievement(
      makeAchievement({
        id: 'ach-2',
        roomId: 'room-1',
        missionId: 'mission-2',
        missionDescription: '무뚝뚝한 캐릭터가 소리 내어 웃게 만들어 보세요.',
        achievedAt: 1_700_000_005_000,
      }),
    );

    const { achievements } = await getAchievementsData();
    expect(achievements).toHaveLength(2);
    expect(achievements.map((a) => a.id)).toEqual(['ach-2', 'ach-1']);
    expect(achievements.find((a) => a.id === 'ach-1')?.achievedReply).toBe(first.achievedReply);
  });

  it('persists deleted achievement tombstone in deletedIds and refuses resurrection', async () => {
    const record = makeAchievement({ id: 'ach-delete-me' });
    await saveAchievement(record);

    const deleted = await deleteAchievement('ach-delete-me');
    expect(deleted.achievements).toHaveLength(0);
    expect(deleted.deletedIds).toContain('ach-delete-me');

    // 새로고침 후 지연 저장 등이 같은 ID를 다시 저장하려 해도 되살아나지 않아야 한다.
    const afterRetrySave = await saveAchievement(record);
    expect(afterRetrySave).toHaveLength(0);

    const reloaded = await getAchievementsData();
    expect(reloaded.achievements).toHaveLength(0);
    expect(reloaded.deletedIds).toContain('ach-delete-me');
  });

  it('invalidates matching v1 achievement when maxVersion=1 while preserving v2 achievement', async () => {
    const v1 = makeAchievement({
      id: 'ach-v1',
      roomId: 'room-1',
      missionId: 'mission-1',
      messageId: 'msg-c1',
      messageVersion: 1,
    });
    await saveAchievement(v1);

    // v1 무효화 (maxVersion: 1) -> 제거되며 영구 tombstone은 남기지 않음
    const afterV1Invalidated = await invalidateAchievementByMessage('room-1', 'mission-1', 'msg-c1', 1);
    expect(afterV1Invalidated.achievements).toHaveLength(0);
    expect(afterV1Invalidated.deletedIds).not.toContain('ach-v1');

    // 같은 미션이 v2 답변에서 다시 달성됨
    const v2 = makeAchievement({
      id: 'ach-v2',
      roomId: 'room-1',
      missionId: 'mission-1',
      messageId: 'msg-c1',
      messageVersion: 2,
      achievedReply: '재생성된 답변에서 다시 주말 약속을 제안했어!',
    });
    await saveAchievement(v2);

    // 뒤늦게 도착한 v1 무효화(maxVersion: 1)는 v2 기록을 지우지 않아야 한다.
    const afterLateV1Invalidation = await invalidateAchievementByMessage(
      'room-1',
      'mission-1',
      'msg-c1',
      1,
    );
    expect(afterLateV1Invalidation.achievements).toHaveLength(1);
    expect(afterLateV1Invalidation.achievements[0]?.id).toBe('ach-v2');
    expect(afterLateV1Invalidation.achievements[0]?.messageVersion).toBe(2);

    // maxVersion: 2 이상이면 v2도 정상 무효화된다.
    const afterV2Invalidation = await invalidateAchievementByMessage(
      'room-1',
      'mission-1',
      'msg-c1',
      2,
    );
    expect(afterV2Invalidation.achievements).toHaveLength(0);
  });
});

describe('background security & dedupe helpers', () => {
  const EXT_ID = 'abcdefghijklmnopabcdefghijklmnop';
  const EXT_ORIGIN = `chrome-extension://${EXT_ID}/`;

  it('isTrustedExtensionSender accepts options.html (with tab) and popup.html, and rejects content scripts, subframes, missing url, and unknown extensions', () => {
    // options.html (open_in_tab: true -> sender.tab populated, frameId: 0)
    expect(
      isTrustedExtensionSender(
        {
          id: EXT_ID,
          url: `${EXT_ORIGIN}options.html`,
          tab: { id: 10 } as chrome.tabs.Tab,
          frameId: 0,
        },
        EXT_ID,
        EXT_ORIGIN,
      ),
    ).toBe(true);

    // popup.html (sender.tab undefined, frameId undefined)
    expect(
      isTrustedExtensionSender(
        {
          id: EXT_ID,
          url: `${EXT_ORIGIN}popup.html`,
        },
        EXT_ID,
        EXT_ORIGIN,
      ),
    ).toBe(true);

    // Web content script on zeta-ai.io
    expect(
      isTrustedExtensionSender(
        {
          id: EXT_ID,
          url: 'https://zeta-ai.io/ko/rooms/room-1',
          tab: { id: 11 } as chrome.tabs.Tab,
          frameId: 0,
        },
        EXT_ID,
        EXT_ORIGIN,
      ),
    ).toBe(false);

    // Subframe inside extension page (frameId: 1)
    expect(
      isTrustedExtensionSender(
        {
          id: EXT_ID,
          url: `${EXT_ORIGIN}options.html`,
          tab: { id: 10 } as chrome.tabs.Tab,
          frameId: 1,
        },
        EXT_ID,
        EXT_ORIGIN,
      ),
    ).toBe(false);

    // Missing sender.url (even without tab — no loose fallback!)
    expect(
      isTrustedExtensionSender(
        {
          id: EXT_ID,
        },
        EXT_ID,
        EXT_ORIGIN,
      ),
    ).toBe(false);

    // Unknown extension ID
    expect(
      isTrustedExtensionSender(
        {
          id: 'zzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzz',
          url: `${EXT_ORIGIN}options.html`,
          frameId: 0,
        },
        EXT_ID,
        EXT_ORIGIN,
      ),
    ).toBe(false);
  });

  it('buildEvaluationDedupeKey distinguishes active mission sets, edited prior user message, and context completeness while remaining order-independent on mission IDs', () => {
    const baseReq: Extract<ExtensionRequest, { type: 'EVALUATE_MISSIONS' }> = {
      type: 'EVALUATE_MISSIONS',
      roomId: 'room-1',
      missions: [SAMPLE_MISSION_1, SAMPLE_MISSION_2],
      targetMessage: {
        id: 'c1',
        version: 1,
        text: '이번 주말에 같이 전시회 보러 갈래?',
        speakerName: '서하',
      },
      postBoundaryMessages: [
        {
          id: 'u1',
          role: 'user',
          text: '이번 주말에 할 일이 없네요.',
          isTarget: false,
        },
        {
          id: 'c1',
          role: 'character',
          speakerName: '서하',
          text: '이번 주말에 같이 전시회 보러 갈래?',
          isTarget: true,
        },
      ],
      hasCompletePostBoundaryContext: true,
      contextByMissionId: {
        [SAMPLE_MISSION_1.id]: { firstMessageNumber: 1, complete: true },
        [SAMPLE_MISSION_2.id]: { firstMessageNumber: 1, complete: true },
      },
    };

    const reorderedMissionsReq: Extract<ExtensionRequest, { type: 'EVALUATE_MISSIONS' }> = {
      ...baseReq,
      missions: [SAMPLE_MISSION_2, SAMPLE_MISSION_1],
    };

    const differentMissionSetReq: Extract<ExtensionRequest, { type: 'EVALUATE_MISSIONS' }> = {
      ...baseReq,
      missions: [SAMPLE_MISSION_1, SAMPLE_MISSION_2, SAMPLE_MISSION_3],
    };

    const swappedMissionReq: Extract<ExtensionRequest, { type: 'EVALUATE_MISSIONS' }> = {
      ...baseReq,
      missions: [SAMPLE_MISSION_1, SAMPLE_MISSION_3],
    };

    const editedUserReq: Extract<ExtensionRequest, { type: 'EVALUATE_MISSIONS' }> = {
      ...baseReq,
      postBoundaryMessages: [
        {
          id: 'u1',
          role: 'user',
          text: '이번 주말에 나랑 단둘이 만나자!',
          isTarget: false,
        },
        baseReq.postBoundaryMessages[1]!,
      ],
    };

    const incompleteContextReq: Extract<ExtensionRequest, { type: 'EVALUATE_MISSIONS' }> = {
      ...baseReq,
      hasCompletePostBoundaryContext: false,
    };

    const perMissionCompleteReq: Extract<ExtensionRequest, { type: 'EVALUATE_MISSIONS' }> = {
      ...baseReq,
      contextByMissionId: {
        ...baseReq.contextByMissionId,
        [SAMPLE_MISSION_2.id]: { firstMessageNumber: 1, complete: false },
      },
    };
    expect(buildEvaluationDedupeKey(baseReq)).toBe(buildEvaluationDedupeKey({
      ...baseReq, contextByMissionId: Object.fromEntries(Object.entries(baseReq.contextByMissionId).reverse()),
    }));
    expect(buildEvaluationDedupeKey(baseReq)).not.toBe(buildEvaluationDedupeKey({
      ...baseReq, contextByMissionId: {
        ...baseReq.contextByMissionId,
        [SAMPLE_MISSION_2.id]: { firstMessageNumber: 2, complete: true },
      },
    }));

    expect(buildEvaluationDedupeKey(baseReq)).toBe(buildEvaluationDedupeKey({ ...baseReq }));
    expect(buildEvaluationDedupeKey(baseReq)).toBe(buildEvaluationDedupeKey(reorderedMissionsReq));
    expect(buildEvaluationDedupeKey(baseReq)).not.toBe(
      buildEvaluationDedupeKey(differentMissionSetReq),
    );
    expect(buildEvaluationDedupeKey(baseReq)).not.toBe(
      buildEvaluationDedupeKey(swappedMissionReq),
    );
    expect(buildEvaluationDedupeKey(baseReq)).not.toBe(buildEvaluationDedupeKey(editedUserReq));
    expect(buildEvaluationDedupeKey(baseReq)).not.toBe(
      buildEvaluationDedupeKey(incompleteContextReq),
    );
    expect(buildEvaluationDedupeKey(baseReq)).not.toBe(
      buildEvaluationDedupeKey(perMissionCompleteReq),
    );
  });
});
