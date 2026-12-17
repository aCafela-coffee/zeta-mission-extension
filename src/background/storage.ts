import { STORAGE_KEYS } from '../shared/config';
import type {
  AchievementRecord,
  ExtensionStatusSummary,
  RoomMissionState,
  UserConsentState,
} from '../shared/types';

const CONSENT_SCHEMA_VERSION = 1;
/** 방 상태가 무한정 쌓이지 않도록 유지할 최대 방 개수 */
const MAX_STORED_ROOMS = 50;

/**
 * 동일 스토리지 키에 대한 읽기-수정-쓰기 경쟁 조건을 막기 위한 경량 직렬화 큐.
 */
const mutationQueues = new Map<string, Promise<unknown>>();

function enqueueMutation<T>(queueKey: string, task: () => Promise<T>): Promise<T> {
  const prev = mutationQueues.get(queueKey) ?? Promise.resolve();
  const next = prev.catch(() => undefined).then(task);
  const tracked = next.finally(() => {
    if (mutationQueues.get(queueKey) === tracked) {
      mutationQueues.delete(queueKey);
    }
  });
  mutationQueues.set(queueKey, tracked);
  return next;
}

function getSessionStorage(): chrome.storage.SessionStorageArea {
  // setAccessLevel을 호출하지 않아 기본값(TRUSTED_CONTEXTS)을 유지한다.
  return chrome.storage.session;
}

function getLocalStorage(): chrome.storage.LocalStorageArea {
  return chrome.storage.local;
}

// ============================================================================
// API Key (chrome.storage.session 전용 — 절대 local에 저장하지 않음)
// ============================================================================

export async function getSessionApiKey(): Promise<string | null> {
  const data = await getSessionStorage().get(STORAGE_KEYS.SESSION_API_KEY);
  const raw = data[STORAGE_KEYS.SESSION_API_KEY];
  if (typeof raw !== 'string') {
    return null;
  }
  const trimmed = raw.trim();
  return trimmed.length > 0 ? trimmed : null;
}

export async function hasSessionApiKey(): Promise<boolean> {
  const key = await getSessionApiKey();
  return key !== null;
}

export async function setSessionApiKey(key: string): Promise<void> {
  const trimmed = key.trim();
  if (trimmed.length === 0) {
    await clearSessionApiKey();
    return;
  }
  await getSessionStorage().set({
    [STORAGE_KEYS.SESSION_API_KEY]: trimmed,
  });
}

export async function clearSessionApiKey(): Promise<void> {
  await getSessionStorage().remove(STORAGE_KEYS.SESSION_API_KEY);
}

// ============================================================================
// 외부 전송 동의 (chrome.storage.local)
// ============================================================================

export async function getConsentState(): Promise<UserConsentState> {
  const data = await getLocalStorage().get(STORAGE_KEYS.LOCAL_CONSENT);
  const raw = data[STORAGE_KEYS.LOCAL_CONSENT] as Partial<UserConsentState> | undefined;
  if (raw && typeof raw.granted === 'boolean') {
    return {
      granted: raw.granted,
      updatedAt: typeof raw.updatedAt === 'number' ? raw.updatedAt : 0,
      version: typeof raw.version === 'number' ? raw.version : CONSENT_SCHEMA_VERSION,
    };
  }
  return {
    granted: false,
    updatedAt: 0,
    version: CONSENT_SCHEMA_VERSION,
  };
}

export async function setConsentState(granted: boolean): Promise<UserConsentState> {
  const next: UserConsentState = {
    granted: Boolean(granted),
    updatedAt: Date.now(),
    version: CONSENT_SCHEMA_VERSION,
  };
  await getLocalStorage().set({
    [STORAGE_KEYS.LOCAL_CONSENT]: next,
  });
  return next;
}

// ============================================================================
// 방별 미션 상태 (chrome.storage.local — 전체 대화 원문은 저장하지 않음)
// ============================================================================

function pruneRoomStates(
  rooms: Record<string, RoomMissionState>,
  keepRoomId: string,
): Record<string, RoomMissionState> {
  const entries = Object.entries(rooms);
  if (entries.length <= MAX_STORED_ROOMS) {
    return rooms;
  }

  // 현재 갱신 중인 방과 진행 중(active/generating)인 방을 우선 보존하고 오래된 비활성 방부터 정리한다.
  const sorted = entries.sort(([idA, stateA], [idB, stateB]) => {
    if (idA === keepRoomId) return -1;
    if (idB === keepRoomId) return 1;
    const activeA = stateA.phase === 'active' || stateA.phase === 'generating' ? 1 : 0;
    const activeB = stateB.phase === 'active' || stateB.phase === 'generating' ? 1 : 0;
    if (activeA !== activeB) return activeB - activeA;
    return (stateB.updatedAt ?? 0) - (stateA.updatedAt ?? 0);
  });

  const pruned: Record<string, RoomMissionState> = {};
  for (const [id, state] of sorted.slice(0, MAX_STORED_ROOMS)) {
    pruned[id] = state;
  }
  return pruned;
}

export async function getAllRoomStates(): Promise<Record<string, RoomMissionState>> {
  const data = await getLocalStorage().get(STORAGE_KEYS.LOCAL_ROOMS);
  const raw = data[STORAGE_KEYS.LOCAL_ROOMS];
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return {};
  }
  return raw as Record<string, RoomMissionState>;
}

export async function getRoomState(roomId: string): Promise<RoomMissionState | null> {
  if (!roomId) return null;
  const rooms = await getAllRoomStates();
  return rooms[roomId] ?? null;
}

export async function saveRoomState(roomState: RoomMissionState): Promise<void> {
  if (!roomState.roomId) return;
  await enqueueMutation('rooms', async () => {
    const rooms = await getAllRoomStates();
    const nextRooms: Record<string, RoomMissionState> = {
      ...rooms,
      [roomState.roomId]: {
        ...roomState,
        updatedAt: roomState.updatedAt || Date.now(),
      },
    };
    const pruned = pruneRoomStates(nextRooms, roomState.roomId);
    await getLocalStorage().set({
      [STORAGE_KEYS.LOCAL_ROOMS]: pruned,
    });
  });
}

// ============================================================================
// 달성 기록 & 삭제된 ID (chrome.storage.local)
// ============================================================================

async function readAchievementsRaw(): Promise<{
  achievements: AchievementRecord[];
  deletedIds: string[];
}> {
  const data = await getLocalStorage().get([
    STORAGE_KEYS.LOCAL_ACHIEVEMENTS,
    STORAGE_KEYS.LOCAL_DELETED_ACHIEVEMENT_IDS,
  ]);

  const rawDeleted = data[STORAGE_KEYS.LOCAL_DELETED_ACHIEVEMENT_IDS];
  const deletedIds = Array.isArray(rawDeleted)
    ? Array.from(new Set(rawDeleted.filter((id): id is string => typeof id === 'string' && id.length > 0)))
    : [];
  const deletedSet = new Set(deletedIds);

  const rawAchievements = data[STORAGE_KEYS.LOCAL_ACHIEVEMENTS];
  const achievements = Array.isArray(rawAchievements)
    ? (rawAchievements as AchievementRecord[])
        .filter((item) => item && typeof item.id === 'string' && !deletedSet.has(item.id))
        .sort((a, b) => b.achievedAt - a.achievedAt)
    : [];

  return { achievements, deletedIds };
}

export async function getAchievementsData(): Promise<{
  achievements: AchievementRecord[];
  deletedIds: string[];
}> {
  return readAchievementsRaw();
}

export async function saveAchievement(record: AchievementRecord): Promise<AchievementRecord[]> {
  return enqueueMutation('achievements', async () => {
    const { achievements, deletedIds } = await readAchievementsRaw();
    const deletedSet = new Set(deletedIds);

    // 사용자가 명시적으로 삭제한 기록 ID는 새로고침이나 지연 응답으로 되살리지 않는다.
    if (deletedSet.has(record.id)) {
      return achievements;
    }

    // 동일 ID 또는 같은 방·같은 미션에 대한 중복 기록을 차단한다.
    const alreadyExists = achievements.some(
      (existing) =>
        existing.id === record.id ||
        (existing.roomId === record.roomId && existing.missionId === record.missionId),
    );
    if (alreadyExists) {
      return achievements;
    }

    const updated = [record, ...achievements].sort((a, b) => b.achievedAt - a.achievedAt);
    await getLocalStorage().set({
      [STORAGE_KEYS.LOCAL_ACHIEVEMENTS]: updated,
    });
    return updated;
  });
}

export async function deleteAchievement(id: string): Promise<{
  achievements: AchievementRecord[];
  deletedIds: string[];
}> {
  return enqueueMutation('achievements', async () => {
    const { achievements, deletedIds } = await readAchievementsRaw();
    const updatedAchievements = achievements.filter((item) => item.id !== id);
    const updatedDeletedIds = deletedIds.includes(id) ? deletedIds : [...deletedIds, id];

    // 삭제 기록과 tombstone을 한 번에 저장해 재시작 후에도 삭제가 유지되게 한다.
    await getLocalStorage().set({
      [STORAGE_KEYS.LOCAL_ACHIEVEMENTS]: updatedAchievements,
      [STORAGE_KEYS.LOCAL_DELETED_ACHIEVEMENT_IDS]: updatedDeletedIds,
    });

    return {
      achievements: updatedAchievements,
      deletedIds: updatedDeletedIds,
    };
  });
}

export async function invalidateAchievementByMessage(
  roomId: string,
  missionId: string,
  messageId: string,
  maxVersion?: number,
): Promise<{
  achievements: AchievementRecord[];
  deletedIds: string[];
}> {
  return enqueueMutation('achievements', async () => {
    const { achievements, deletedIds } = await readAchievementsRaw();
    const updatedAchievements = achievements.filter((item) => {
      const matchesMessage =
        item.roomId === roomId &&
        item.missionId === missionId &&
        item.messageId === messageId;
      if (!matchesMessage) {
        return true;
      }
      // maxVersion이 주어지면 해당 버전 이하의 기록만 무효화해
      // 지연된 구버전 무효화 요청이 새로 달성된 최신 버전 기록을 지우지 않도록 보호한다.
      if (typeof maxVersion === 'number' && item.messageVersion > maxVersion) {
        return true;
      }
      return false;
    });

    if (updatedAchievements.length !== achievements.length) {
      // 수정·삭제·재생성으로 인한 무효화는 영구 삭제 tombstone을 남기지 않아
      // 새 버전의 답변에서 다시 달성할 때 정상 기록될 수 있게 한다.
      await getLocalStorage().set({
        [STORAGE_KEYS.LOCAL_ACHIEVEMENTS]: updatedAchievements,
      });
    }

    return {
      achievements: updatedAchievements,
      deletedIds,
    };
  });
}

// ============================================================================
// 디버그 모드 (chrome.storage.local)
// ============================================================================

export async function getDebugMode(): Promise<boolean> {
  const data = await getLocalStorage().get(STORAGE_KEYS.LOCAL_DEBUG_MODE);
  return Boolean(data[STORAGE_KEYS.LOCAL_DEBUG_MODE]);
}

export async function setDebugMode(enabled: boolean): Promise<boolean> {
  const next = Boolean(enabled);
  await getLocalStorage().set({ [STORAGE_KEYS.LOCAL_DEBUG_MODE]: next });
  return next;
}

// ============================================================================
// 상태 요약
// ============================================================================

export async function getExtensionStatusSummary(): Promise<ExtensionStatusSummary> {
  const [consent, hasKey, achievementsData, debugMode] = await Promise.all([
    getConsentState(),
    hasSessionApiKey(),
    getAchievementsData(),
    getDebugMode(),
  ]);
  return {
    consent,
    hasApiKey: hasKey,
    achievementsCount: achievementsData.achievements.length,
    debugMode,
  };
}
