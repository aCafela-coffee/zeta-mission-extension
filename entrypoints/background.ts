import { defineBackground } from 'wxt/utils/define-background';
import { evaluateMissions, generateMissions } from '../src/background/geminiClient';
import {
  clearSessionApiKey,
  deleteAchievement,
  getAchievementsData,
  getConsentState,
  getExtensionStatusSummary,
  getRoomState,
  getSessionApiKey,
  invalidateAchievementByMessage,
  saveAchievement,
  saveRoomState,
  setConsentState,
  setDebugMode,
  setSessionApiKey,
} from '../src/background/storage';
import { hashText } from '../src/dom/timelineReconciler';
import { parseZetaRoomId } from '../src/dom/zetaAdapter';
import type { ExtensionRequest, ExtensionResponse, TabPushMessage } from '../src/shared/protocol';
import type { ChatObservationSnapshot } from '../src/shared/types';

/** 동일 대상(방·미션·메시지·버전·문맥 해시)에 대한 동시 판정 요청 중복 방지 맵 */
const inFlightEvaluations = new Map<string, Promise<ExtensionResponse>>();

/**
 * 하위 iframe(frame.pingpong.ai)이 최상위 프레임 준비 전에 먼저 보낸 스냅샷을
 * 탭 단위로 임시 캐싱해, top-frame 초기화·복귀 시 즉시 재전달할 수 있게 한다.
 */
const tabFrameSnapshotCache = new Map<
  number,
  { roomId: string; snapshot: ChatObservationSnapshot }
>();

function isExtensionRequest(value: unknown): value is ExtensionRequest {
  return Boolean(
    value &&
      typeof value === 'object' &&
      'type' in value &&
      typeof (value as { type: unknown }).type === 'string',
  );
}

/**
 * API 키 저장·삭제 요청이 현재 확장의 신뢰 페이지(options.html / popup.html 등) 최상위 프레임에서 왔는지 엄격히 검증한다.
 * options_ui가 open_in_tab: true로 열릴 때도 sender.url은 chrome-extension://<id>/... 출처를 가지므로 허용되고,
 * 웹 페이지 콘텐츠 스크립트나 하위 iframe, 타 확장은 모두 차단된다.
 */
export function isTrustedExtensionSender(
  sender: chrome.runtime.MessageSender,
  extensionId: string,
  extensionOrigin: string,
): boolean {
  return (
    sender.id === extensionId &&
    typeof sender.url === 'string' &&
    sender.url.startsWith(extensionOrigin) &&
    (sender.frameId === undefined || sender.frameId === 0)
  );
}

/**
 * 판정 대상 메시지 식별자뿐 아니라 활성 미션 ID 목록과 미션 시작 이후 대화 문맥까지 해시에 포함해,
 * 활성 미션 구성이 바뀌었거나 이전 사용자 메시지가 수정된 직후의 새 판정 요청이
 * 이전 조건의 진행 중 Promise를 재사용하지 않도록 한다.
 */
export function buildEvaluationDedupeKey(
  request: Extract<ExtensionRequest, { type: 'EVALUATE_MISSIONS' }>,
): string {
  const missionIdsKey = request.missions
    .map((mission) => mission.id)
    .sort()
    .join(',');
  const completeByMissionSig = JSON.stringify(
    Object.entries(request.contextByMissionId)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([id, ctx]) => [id, ctx.firstMessageNumber, ctx.complete, ctx.issue ?? null]),
  );
  const contextSignature = [
    ...request.postBoundaryMessages.map((m) => `${m.id}:${m.role}:${m.text}`),
    `complete:${request.hasCompletePostBoundaryContext ? '1' : '0'}`,
    ...(completeByMissionSig ? [`missionComplete:${completeByMissionSig}`] : []),
  ].join('\n');
  const contextHash = hashText(contextSignature);
  return `${request.roomId}:${missionIdsKey}:${request.targetMessage.id}:v${request.targetMessage.version}:${contextHash}`;
}

function getBroadcastTabUrlPatterns(): string[] {
  const patterns = ['https://zeta-ai.io/*'];
  if (import.meta.env.MODE === 'test') {
    patterns.push('http://127.0.0.1/*', 'http://localhost/*');
  }
  return patterns;
}

/**
 * 동의 상태, API 키 유무, 달성 기록 수가 변경되면 열려 있는 제타 탭에 즉시 알린다.
 */
async function broadcastStatusChanged(): Promise<void> {
  try {
    const status = await getExtensionStatusSummary();
    const message: TabPushMessage = {
      type: 'STATUS_CHANGED',
      status,
    };
    const tabs = await chrome.tabs.query({ url: getBroadcastTabUrlPatterns() });
    await Promise.all(
      tabs
        .filter((tab): tab is chrome.tabs.Tab & { id: number } => typeof tab.id === 'number')
        .map((tab) =>
          chrome.tabs.sendMessage(tab.id, message, { frameId: 0 }).catch(() => {
            // 콘텐츠 스크립트가 아직 준비되지 않았거나 비활성화된 탭의 오류는 무시한다.
          }),
        ),
    );
  } catch {
    // 탭 브로드캐스트 실패가 주 요청 처리를 방해하지 않도록 한다.
  }
}

async function requireConsentAndApiKey(): Promise<
  { ok: true; apiKey: string } | { ok: false; response: ExtensionResponse }
> {
  const consent = await getConsentState();
  if (!consent.granted) {
    return {
      ok: false,
      response: {
        ok: false,
        error: {
          code: 'CONSENT_REQUIRED',
          message: '외부 AI 전송 동의가 필요합니다. 안내를 확인하고 동의한 뒤 다시 시도해 주세요.',
          retryable: false,
        },
      },
    };
  }

  const apiKey = await getSessionApiKey();
  if (!apiKey) {
    return {
      ok: false,
      response: {
        ok: false,
        error: {
          code: 'MISSING_KEY',
          message: 'Gemini API 키가 설정되지 않았습니다. 확장 설정에서 키를 입력해 주세요.',
          retryable: false,
          requiresSettings: true,
        },
      },
    };
  }

  return { ok: true, apiKey };
}

async function handleRequest(
  request: ExtensionRequest,
  sender: chrome.runtime.MessageSender,
): Promise<ExtensionResponse> {
  switch (request.type) {
    case 'GET_STATUS': {
      const status = await getExtensionStatusSummary();
      return { ok: true, type: 'STATUS', status };
    }

    case 'SET_CONSENT': {
      const consent = await setConsentState(request.granted);
      await broadcastStatusChanged();
      return { ok: true, type: 'CONSENT_UPDATED', consent };
    }

    case 'SET_DEBUG_MODE': {
      const debugMode = await setDebugMode(request.enabled);
      await broadcastStatusChanged();
      return { ok: true, type: 'DEBUG_MODE_UPDATED', debugMode };
    }

    case 'SET_API_KEY': {
      if (!isTrustedExtensionSender(sender, chrome.runtime.id, chrome.runtime.getURL(''))) {
        return {
          ok: false,
          error: {
            code: 'UNKNOWN',
            message: '콘텐츠 스크립트에서는 API 키를 설정할 수 없습니다. 확장 설정 페이지를 이용해 주세요.',
            retryable: false,
            requiresSettings: true,
          },
        };
      }

      const trimmed = typeof request.apiKey === 'string' ? request.apiKey.trim() : '';
      if (trimmed.length === 0) {
        return {
          ok: false,
          error: {
            code: 'INVALID_KEY',
            message: '비어 있는 API 키는 저장할 수 없습니다.',
            retryable: false,
            requiresSettings: true,
          },
        };
      }

      await setSessionApiKey(trimmed);
      await broadcastStatusChanged();
      return { ok: true, type: 'API_KEY_UPDATED', hasApiKey: true };
    }

    case 'CLEAR_API_KEY': {
      if (!isTrustedExtensionSender(sender, chrome.runtime.id, chrome.runtime.getURL(''))) {
        return {
          ok: false,
          error: {
            code: 'UNKNOWN',
            message: '콘텐츠 스크립트에서는 API 키를 삭제할 수 없습니다. 확장 설정 페이지를 이용해 주세요.',
            retryable: false,
            requiresSettings: true,
          },
        };
      }

      await clearSessionApiKey();
      await broadcastStatusChanged();
      return { ok: true, type: 'API_KEY_UPDATED', hasApiKey: false };
    }

    case 'OPEN_OPTIONS_PAGE': {
      await chrome.runtime.openOptionsPage();
      return { ok: true, type: 'OPTIONS_OPENED' };
    }

    case 'GET_ROOM_STATE': {
      const roomState = await getRoomState(request.roomId);
      return { ok: true, type: 'ROOM_STATE', roomState };
    }

    case 'SAVE_ROOM_STATE': {
      await saveRoomState(request.roomState);
      return { ok: true, type: 'ROOM_STATE_SAVED' };
    }

    case 'GET_ACHIEVEMENTS': {
      const { achievements, deletedIds } = await getAchievementsData();
      return { ok: true, type: 'ACHIEVEMENTS', achievements, deletedIds };
    }

    case 'SAVE_ACHIEVEMENT': {
      const achievements = await saveAchievement(request.achievement);
      await broadcastStatusChanged();
      return { ok: true, type: 'ACHIEVEMENT_SAVED', achievements };
    }

    case 'DELETE_ACHIEVEMENT': {
      const { achievements, deletedIds } = await deleteAchievement(request.achievementId);
      await broadcastStatusChanged();
      return { ok: true, type: 'ACHIEVEMENT_DELETED', achievements, deletedIds };
    }

    case 'INVALIDATE_ACHIEVEMENT_BY_MESSAGE': {
      const { achievements, deletedIds } = await invalidateAchievementByMessage(
        request.roomId,
        request.missionId,
        request.messageId,
        request.maxVersion,
      );
      await broadcastStatusChanged();
      return { ok: true, type: 'ACHIEVEMENT_DELETED', achievements, deletedIds };
    }

    case 'GENERATE_MISSIONS': {
      const gate = await requireConsentAndApiKey();
      if (!gate.ok) {
        return gate.response;
      }

      const result = await generateMissions({
        apiKey: gate.apiKey,
        characterName: request.characterName,
        characterProfile: request.characterProfile,
        recentMessages: request.recentMessages,
        completedMissions: request.completedMissions,
        count: request.count,
        excludeMissions: request.excludeMissions,
      });

      if (!result.ok) {
        return { ok: false, error: result.error };
      }

      return {
        ok: true,
        type: 'MISSIONS_GENERATED',
        candidates: result.candidates,
      };
    }

    case 'EVALUATE_MISSIONS': {
      const gate = await requireConsentAndApiKey();
      if (!gate.ok) {
        return gate.response;
      }

      const dedupeKey = buildEvaluationDedupeKey(request);
      const existing = inFlightEvaluations.get(dedupeKey);
      if (existing) {
        return existing;
      }

      const pending = (async (): Promise<ExtensionResponse> => {
        const evaluated = await evaluateMissions({
          apiKey: gate.apiKey,
          roomId: request.roomId,
          missions: request.missions,
          targetMessage: request.targetMessage,
          postBoundaryMessages: request.postBoundaryMessages,
          hasCompletePostBoundaryContext: request.hasCompletePostBoundaryContext,
          contextByMissionId: request.contextByMissionId,
        });

        if (!evaluated.ok) {
          return { ok: false, error: evaluated.error };
        }

        return {
          ok: true,
          type: 'MISSIONS_EVALUATED',
          result: evaluated.result,
        };
      })().finally(() => {
        if (inFlightEvaluations.get(dedupeKey) === pending) {
          inFlightEvaluations.delete(dedupeKey);
        }
      });

      inFlightEvaluations.set(dedupeKey, pending);
      return pending;
    }

    case 'FRAME_OBSERVATION': {
      // 하위 iframe(frame.pingpong.ai)의 관찰 스냅샷에 최상위 탭 URL 기준 roomId를 각인하고
      // 캐시에 저장한 뒤 최상위 프레임(frameId: 0)으로 중계한다.
      if (sender.tab?.id != null && sender.frameId !== 0) {
        const tabRoomId = parseZetaRoomId(sender.tab.url ?? '');
        if (!tabRoomId) {
          return { ok: true, type: 'ACK' };
        }

        const stampedSnapshot: ChatObservationSnapshot = {
          ...request.snapshot,
          roomId: tabRoomId,
        };
        tabFrameSnapshotCache.set(sender.tab.id, {
          roomId: tabRoomId,
          snapshot: stampedSnapshot,
        });

        const relayMessage: TabPushMessage = {
          type: 'RELAY_FRAME_OBSERVATION',
          snapshot: stampedSnapshot,
        };
        void chrome.tabs
          .sendMessage(sender.tab.id, relayMessage, { frameId: 0 })
          .catch(() => {
            // 수신 측 top-frame 콘텐츠 스크립트가 아직 준비되지 않았을 때의 오류는 무시한다.
          });
      }
      return { ok: true, type: 'ACK' };
    }

    case 'REQUEST_FRAME_SNAPSHOT': {
      if (sender.tab?.id != null) {
        const tabId = sender.tab.id;
        const cached = tabFrameSnapshotCache.get(tabId);

        if (request.reset && cached && cached.roomId !== request.roomId) {
          tabFrameSnapshotCache.delete(tabId);
        }

        if (!request.reset && cached && cached.roomId === request.roomId) {
          const relayMessage: TabPushMessage = {
            type: 'RELAY_FRAME_OBSERVATION',
            snapshot: cached.snapshot,
          };
          void chrome.tabs
            .sendMessage(tabId, relayMessage, { frameId: 0 })
            .catch(() => {
              // 수신 측 top-frame 오류는 무시한다.
            });
        }

        // frameId를 지정하지 않고 탭 전체로 전송해 하위 pingpong iframe이 즉시 최신 스냅샷을 푸시하도록 요청한다.
        const pullMessage: TabPushMessage = {
          type: 'PINGPONG_PULL_SNAPSHOT',
          roomId: request.roomId,
          reset: request.reset,
        };
        void chrome.tabs.sendMessage(tabId, pullMessage).catch(() => {
          // 하위 iframe이 없는 페이지(직접 렌더링 페이지 등)에서의 오류는 무시한다.
        });
      }
      return { ok: true, type: 'ACK' };
    }
  }
}

export default defineBackground(() => {
  chrome.tabs.onRemoved.addListener((tabId) => {
    tabFrameSnapshotCache.delete(tabId);
  });

  chrome.runtime.onMessage.addListener((message: unknown, sender, sendResponse) => {
    if (!isExtensionRequest(message)) {
      return false;
    }

    void handleRequest(message, sender)
      .then((response) => {
        sendResponse(response);
      })
      .catch(() => {
        sendResponse({
          ok: false,
          error: {
            code: 'UNKNOWN',
            message: '백그라운드 요청 처리 중 예기치 않은 오류가 발생했습니다.',
            retryable: true,
          },
        } satisfies ExtensionResponse);
      });

    // 비동기 sendResponse를 사용하므로 true를 동기 반환한다.
    return true;
  });
});
