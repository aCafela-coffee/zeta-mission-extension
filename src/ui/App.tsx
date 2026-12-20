import { prepareEvaluationContext } from '../core/evaluationContext';
import { hasDuplicateDescription } from '../core/evaluator';
import type { EvaluationTrigger } from '../shared/types';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  createInitialRoomState,
  findNextEvaluationTarget,
  missionReducer,
  type MissionAction,
} from '../core/missionReducer';
import {
  countTurnsAfterBoundary,
  getPostBoundaryMessages,
} from '../core/turnCounter';
import {
  createZetaDomObserver,
  extractHostRoomContext,
  parseZetaRoomId,
  type ZetaDomObserver,
} from '../dom/zetaAdapter';
import { GEMINI_CONFIG } from '../shared/config';
import type { ExtensionRequest, ExtensionResponse, TabPushMessage } from '../shared/protocol';
import type {
  AchievementRecord,
  ChatObservationSnapshot,
  DebugEvaluationSnapshot,
  DebugLogEntry,
  ExtensionStatusSummary,
  ObservedMessage,
  RoomContext,
  RoomMissionItem,
  RoomMissionState,
} from '../shared/types';
import { ActiveMissionCard } from './components/ActiveMissionCard';
import { CelebrationBanner } from './components/CelebrationBanner';
import { ConsentModal } from './components/ConsentModal';
import { DebugPanel } from './components/DebugPanel';
import { EntryBar } from './components/EntryBar';
import { HistoryPanel } from './components/HistoryModal';

interface AppProps {
  shadowRoot: ShadowRoot;
  currentUrl: string;
}

type PopoverTab = 'missions' | 'history' | 'debug';

interface ObservedDebugState {
  source: 'pingpong-frame' | 'top-frame' | 'none';
  messages: ObservedMessage[];
  isStreaming: boolean;
  observedAt: number;
}

const DEFAULT_STATUS: ExtensionStatusSummary = {
  consent: { granted: false, updatedAt: 0, version: 1 },
  hasApiKey: false,
  achievementsCount: 0,
  debugMode: false,
};

const EMPTY_OBSERVED_STATE: ObservedDebugState = {
  source: 'none',
  messages: [],
  isStreaming: false,
  observedAt: 0,
};

const SCENE_HEADER_SELECTOR = '[data-testid="scene-header"]';
const PINGPONG_IFRAME_SELECTOR = 'iframe[src*="frame.pingpong.ai"]';
const INITIAL_LAYOUT_RESYNC_MS = 6_000;
const INITIAL_LAYOUT_RESYNC_INTERVAL_MS = 400;
const MAX_DEBUG_LOGS = 12;

async function sendRuntimeMessage(request: ExtensionRequest): Promise<ExtensionResponse> {
  try {
    return await chrome.runtime.sendMessage(request);
  } catch {
    return {
      ok: false,
      error: {
        code: 'UNKNOWN',
        message: '확장 프로그램과 통신하지 못했어요. 페이지를 새로고침해 주세요.',
        retryable: true,
      },
    };
  }
}

function getActiveMissions(state: RoomMissionState): RoomMissionItem[] {
  return state.missions.filter((mission) => mission.status === 'active');
}

function isValidStoredRoomState(candidate: unknown): candidate is RoomMissionState {
  if (!candidate || typeof candidate !== 'object') return false;
  const record = candidate as Partial<RoomMissionState>;
  return typeof record.roomId === 'string' && Array.isArray(record.missions);
}

export function App({ shadowRoot, currentUrl }: AppProps) {
  const roomId = useMemo(() => parseZetaRoomId(currentUrl), [currentUrl]);

  const [status, setStatus] = useState<ExtensionStatusSummary>(DEFAULT_STATUS);
  const [achievements, setAchievements] = useState<AchievementRecord[]>([]);
  const [roomState, setRoomState] = useState<RoomMissionState>(() =>
    createInitialRoomState(roomId ?? ''),
  );
  const [roomContext, setRoomContext] = useState<RoomContext | null>(() =>
    roomId ? extractHostRoomContext(document, currentUrl) : null,
  );

  const [popoverOpen, setPopoverOpen] = useState(false);
  const [activeTab, setActiveTab] = useState<PopoverTab>('missions');
  const [consentModalOpen, setConsentModalOpen] = useState(false);
  const consentActionRef = useRef<(() => void) | null>(null);
  const [consentBusy, setConsentBusy] = useState(false);
  const [consentError, setConsentError] = useState<string | null>(null);
  const [regeneratingMissionIds, setRegeneratingMissionIds] = useState<string[]>([]);
  const [announcement, setAnnouncement] = useState('');

  // 디버그 탭 전용 메모리 상태 (chrome.storage.local에 저장하지 않음, API 키 미포함)
  const [observedState, setObservedState] = useState<ObservedDebugState>(EMPTY_OBSERVED_STATE);
  const [debugLogs, setDebugLogs] = useState<DebugLogEntry[]>([]);
  const [lastDebugEval, setLastDebugEval] = useState<DebugEvaluationSnapshot | null>(null);

  // 비동기 콜백이 방 전환·중복 판정·구버전 응답을 안전하게 걸러낼 수 있도록 최신 상태를 ref로 동기화한다.
  const currentRoomIdRef = useRef<string | null>(roomId);
  const roomStateRef = useRef<RoomMissionState>(roomState);
  const statusRef = useRef<ExtensionStatusSummary>(status);
  const achievementsRef = useRef<AchievementRecord[]>(achievements);
  const roomContextRef = useRef<RoomContext | null>(roomContext);
  const messagesRef = useRef<ObservedMessage[]>([]);
  const preferPingpongFrameRef = useRef(false);
  const isHydratedRef = useRef(false);
  const generationSeqRef = useRef(0);
  const regeneratingMissionIdsRef = useRef<Set<string>>(new Set());
  // 진행 중 판정과 방 전환·미션 재생성·대화 수정/삭제/재생성을 구분하기 위한 단조 증가 에포크
  const evalEpochRef = useRef(0);
  const inFlightEvalKeyRef = useRef<string | null>(null);
  const observerRef = useRef<ZetaDomObserver | null>(null);
  const popoverRef = useRef<HTMLElement | null>(null);
  const lastSnapshotLogSigRef = useRef<string>('');
  const lastSkipLogSigRef = useRef<string>('');

  currentRoomIdRef.current = roomId;
  statusRef.current = status;
  achievementsRef.current = achievements;
  roomContextRef.current = roomContext;

  const appendDebugLog = useCallback((event: string, detail: string) => {
    const entry: DebugLogEntry = { at: Date.now(), event, detail };
    setDebugLogs((prev) => [entry, ...prev].slice(0, MAX_DEBUG_LOGS));
  }, []);

  const announce = useCallback((message: string) => {
    setAnnouncement('');
    requestAnimationFrame(() => {
      setAnnouncement(message);
    });
  }, []);

  const closePopoverAndRestoreFocus = useCallback(() => {
    setPopoverOpen(false);
    requestAnimationFrame(() => {
      const entryBtn = shadowRoot.querySelector<HTMLElement>('[data-testid="zsm-entry-btn"]');
      entryBtn?.focus({ preventScroll: true });
    });
  }, [shadowRoot]);

  // 저장된 오류와 별개로 지금 사용자가 요청한 작업만 동의·키 확인 후 재개한다.
  const setConsentAction = useCallback((action: (() => void) | null) => {
    consentActionRef.current = action;
    setConsentModalOpen(action !== null);
    setConsentBusy(false);
    setConsentError(null);
  }, []);

  const resumeConsentAction = useCallback(() => {
    const action = consentActionRef.current;
    setConsentAction(null);
    setActiveTab('missions');
    setPopoverOpen(true);
    action?.();
  }, [setConsentAction]);

  // 디버그 모드가 꺼지면 디버그 탭에서 즉시 미션 탭으로 복귀한다.
  useEffect(() => {
    if (!status.debugMode && activeTab === 'debug') {
      setActiveTab('missions');
    }
  }, [status.debugMode, activeTab]);

  // 팝오버 키보드 접근성: 열릴 때 탭/패널로 포커스를 이동하고, Escape로 닫아 트리거 버튼에 포커스를 복원한다.
  // 사용자가 팝오버를 열어둔 채 제타 채팅창에 입력할 수 있도록 Tab 트랩은 ConsentModal에만 유지한다.
  useEffect(() => {
    if (!popoverOpen || consentModalOpen) return;

    const frameId = requestAnimationFrame(() => {
      const popover = popoverRef.current;
      if (!popover) return;
      const selectedTab = popover.querySelector<HTMLElement>('[role="tab"][aria-selected="true"]');
      (selectedTab ?? popover).focus({ preventScroll: true });
    });

    return () => cancelAnimationFrame(frameId);
  }, [popoverOpen, consentModalOpen]);

  const persistRoomState = useCallback((nextState: RoomMissionState) => {
    if (!nextState.roomId) return;
    void sendRuntimeMessage({ type: 'SAVE_ROOM_STATE', roomState: nextState });
  }, []);

  const applyAction = useCallback(
    (action: MissionAction, options?: { persist?: boolean }) => {
      const reduced = missionReducer(roomStateRef.current, action);
      roomStateRef.current = reduced.state;
      setRoomState(reduced.state);
      if (options?.persist !== false && reduced.state.roomId) {
        persistRoomState(reduced.state);
      }
      return reduced;
    },
    [persistRoomState],
  );

  const refreshHostContext = useCallback(() => {
    const activeRoomId = currentRoomIdRef.current;
    if (!activeRoomId) {
      setRoomContext(null);
      return;
    }
    const nextHost = extractHostRoomContext(document, window.location.href);
    if (!nextHost) return;
    setRoomContext((prev) => {
      if (!prev || prev.roomId !== nextHost.roomId) {
        return nextHost;
      }
      // 이미 iframe 스냅샷으로 얻은 더 풍부한 캐릭터명·아바타·프로필이 있다면 덮어쓰지 않고 보존한다.
      return {
        ...nextHost,
        characterName:
          nextHost.characterName && nextHost.characterName !== '캐릭터'
            ? nextHost.characterName
            : prev.characterName,
        characterAvatarUrl: nextHost.characterAvatarUrl ?? prev.characterAvatarUrl,
        characterProfile: nextHost.characterProfile ?? prev.characterProfile,
      };
    });
  }, []);

  const refreshAchievements = useCallback(async () => {
    const res = await sendRuntimeMessage({ type: 'GET_ACHIEVEMENTS' });
    if (res.ok && res.type === 'ACHIEVEMENTS') {
      achievementsRef.current = res.achievements;
      setAchievements(res.achievements);
      setStatus((prev) => ({ ...prev, achievementsCount: res.achievements.length }));
    }
  }, []);

  const runEvaluationForTarget = useCallback(
    async (
      target: ObservedMessage,
      activeMissions: RoomMissionItem[],
      messagesSnapshot: ObservedMessage[],
      options?: { force?: boolean; trigger?: EvaluationTrigger },
    ) => {
      const activeRoomId = currentRoomIdRef.current;
      const state = roomStateRef.current;
      if (
        !activeRoomId ||
        state.roomId !== activeRoomId ||
        state.phase !== 'active' ||
        activeMissions.length === 0
      ) {
        return;
      }

      const missionIdsKey = activeMissions.map((m) => m.id).join(',');
      const evalKey = `${evalEpochRef.current}:${activeRoomId}:${missionIdsKey}:${target.id}:v${target.version}`;
      if (!options?.force && inFlightEvalKeyRef.current === evalKey) {
        return;
      }

      const requestEpoch = evalEpochRef.current;
      inFlightEvalKeyRef.current = evalKey;
      applyAction(
        {
          type: 'START_EVALUATION',
          messageId: target.id,
          messageVersion: target.version,
        },
        { persist: false },
      );

      const trigger = options?.trigger ?? 'new_reply';
      const { messages: contextList, byMissionId: contextByMissionId, tooLong } =
        prepareEvaluationContext({ messages: messagesSnapshot, target, missions: activeMissions });
      const ranges = activeMissions.map((mission, index) => ({
        ...contextByMissionId[mission.id]!,
        label: `미션 ${index + 1} · ${mission.description}`,
        lastMessageNumber: contextList.length,
      }));
      const hasCompletePostBoundaryContext = ranges.every((range) => range.complete);
      if (tooLong) {
        inFlightEvalKeyRef.current = null;
        const evaluatedAt = Date.now();
        const messageId = target.id;
        const messageVersion = target.version;
        setLastDebugEval({ evaluatedAt, messageId, messageVersion, ranges, targetText: '',
          hasCompletePostBoundaryContext, postBoundaryCount: 0, results: [] });
        // 전송하지 못한 답변도 처리 완료로 기록해야 같은 DOM 이벤트로 재시도하지 않는다.
        applyAction({
          type: 'APPLY_BATCH_EVALUATION_RESULT', trigger, contextByMissionId,
          result: { roomId: activeRoomId, messageId, messageVersion, evaluatedAt,
            results: activeMissions.map(({ id }) => ({ missionId: id, verdict: 'in_progress', scores: [] })) },
          turnsByMissionId: {}, targetMessageText: '',
        });
        return;
      }

      lastSkipLogSigRef.current = '';
      appendDebugLog(
        'eval: 요청',
        `${target.id} v${target.version} (활성 ${activeMissions.length}개, post ${contextList.length}건, completeCtx=${hasCompletePostBoundaryContext})`,
      );

      const response = await sendRuntimeMessage({
        type: 'EVALUATE_MISSIONS',
        roomId: activeRoomId,
        missions: activeMissions,
        targetMessage: {
          id: target.id,
          version: target.version,
          text: target.text,
          speakerName: target.speakerName,
        },
        postBoundaryMessages: contextList,
        hasCompletePostBoundaryContext,
        contextByMissionId,
      });

      if (inFlightEvalKeyRef.current === evalKey) {
        inFlightEvalKeyRef.current = null;
      }

      const latestMessages =
        messagesRef.current.length > 0 ? messagesRef.current : messagesSnapshot;
      const targetStillMatches = latestMessages.some(
        (m) => m.id === target.id && m.version === target.version,
      );

      // 방 이동, 미션 재생성, 대화 수정·삭제·재생성, 또는 대상 메시지 버전 변경 시 늦게 도착한 응답을 폐기한다.
      if (
        requestEpoch !== evalEpochRef.current ||
        currentRoomIdRef.current !== activeRoomId ||
        !targetStillMatches
      ) {
        if (currentRoomIdRef.current === activeRoomId) {
          appendDebugLog(
            'skip: 에포크 불일치 폐기',
            `${target.id} v${target.version} (epoch=${requestEpoch}/${evalEpochRef.current}, match=${targetStillMatches})`,
          );
        }

        // 다른 판정이 진행 중이지 않은데 isEvaluating 플래그만 남아 있다면 안전하게 해제해 교착을 방지한다.
        if (
          currentRoomIdRef.current === activeRoomId &&
          inFlightEvalKeyRef.current === null &&
          roomStateRef.current.phase === 'active' &&
          roomStateRef.current.isEvaluating
        ) {
          const cleared: RoomMissionState = {
            ...roomStateRef.current,
            isEvaluating: false,
          };
          roomStateRef.current = cleared;
          setRoomState(cleared);
          const nextEval = findNextEvaluationTarget(cleared, latestMessages);
          const eligibleAfterClear = nextEval
            ? nextEval.activeMissions.filter((m) => !regeneratingMissionIdsRef.current.has(m.id))
            : [];
          if (
            nextEval &&
            eligibleAfterClear.length > 0 &&
            statusRef.current.consent.granted &&
            statusRef.current.hasApiKey
          ) {
            void runEvaluationForTarget(nextEval.target, eligibleAfterClear, latestMessages, nextEval);
          }
        }
        return;
      }

      // 판정 대기 중 이후 턴이 추가되더라도 달성 대상 메시지 시점(m.index <= target.index)까지의 턴 수로 정확히 집계한다.
      const messagesUpToTarget = latestMessages.filter((m) => m.index <= target.index);
      const turnsByMissionId: Record<string, number> = {};
      for (const mission of activeMissions) {
        turnsByMissionId[mission.id] = countTurnsAfterBoundary(
          messagesUpToTarget,
          mission.boundaryMessageId,
          mission.boundaryIndex,
        );
      }

      if (response.ok && response.type === 'MISSIONS_EVALUATED') {
        setLastDebugEval({
          evaluatedAt: response.result.evaluatedAt,
          messageId: response.result.messageId,
          messageVersion: response.result.messageVersion,
          targetText: target.text,
          hasCompletePostBoundaryContext,
          ranges,
          postBoundaryCount: contextList.length,
          results: response.result.results,
        });

        const verdictSummary = response.result.results.map((r) => r.verdict).join(', ');
        appendDebugLog(
          'eval: 완료',
          `${response.result.messageId} v${response.result.messageVersion} -> [${verdictSummary}]`,
        );

        // 디버그 탭에서 이미 판정된 메시지의 즉시 재판정을 강제 실행한 경우, 중복 방지 커서를 잠시 비워 최신 결과를 반영한다.
        if (
          options?.force &&
          roomStateRef.current.lastEvaluatedMessageId === response.result.messageId &&
          roomStateRef.current.lastEvaluatedMessageVersion >= response.result.messageVersion
        ) {
          roomStateRef.current = {
            ...roomStateRef.current,
            lastEvaluatedMessageId: null,
            lastEvaluatedMessageVersion: 0,
          };
        }

        const reduced = applyAction({
          type: 'APPLY_BATCH_EVALUATION_RESULT',
          result: response.result,
          targetMessageText: target.text,
          turnsByMissionId,
          trigger,
          contextByMissionId,
        });

        if (reduced.newAchievements && reduced.newAchievements.length > 0) {
          for (const achievement of reduced.newAchievements) {
            const saveRes = await sendRuntimeMessage({
              type: 'SAVE_ACHIEVEMENT',
              achievement,
            });
            if (currentRoomIdRef.current !== activeRoomId) {
              return;
            }
            if (saveRes.ok && saveRes.type === 'ACHIEVEMENT_SAVED') {
              achievementsRef.current = saveRes.achievements;
              setAchievements(saveRes.achievements);
              setStatus((prev) => ({ ...prev, achievementsCount: saveRes.achievements.length }));
            }
          }

          const firstAchievement = reduced.newAchievements[0];
          if (reduced.newAchievements.length === 1 && firstAchievement) {
            announce(`미션을 달성했어요! ${firstAchievement.missionDescription}`);
          } else {
            announce(`미션 ${reduced.newAchievements.length}개를 동시에 달성했어요!`);
          }
        } else {
          const failedItem = response.result.results.find((item) => item.verdict === 'failure');
          const invalidItem = response.result.results.find((item) => item.verdict === 'invalid');
          if (failedItem) {
            const failedMission = activeMissions.find((m) => m.id === failedItem.missionId);
            announce(
              failedMission
                ? `미션이 금지 조건으로 종료되었어요: ${failedMission.description}`
                : '미션 중 하나가 금지 조건으로 종료되었어요.',
            );
          } else if (invalidItem) {
            announce('대리 서술이나 메타 명령으로 보인 답변은 건너뛰고 미션을 계속 진행해요.');
          }
        }

        // 판정 도중 더 새로운 확정 답변이 도착했고 활성 미션이 남아 있다면 이어서 판정한다.
        if (currentRoomIdRef.current === activeRoomId && roomStateRef.current.phase === 'active') {
          const currentMessages =
            messagesRef.current.length > 0 ? messagesRef.current : latestMessages;
          const followUp = findNextEvaluationTarget(roomStateRef.current, currentMessages);
          if (
            followUp &&
            followUp.activeMissions.length > 0 &&
            statusRef.current.consent.granted &&
            statusRef.current.hasApiKey
          ) {
            void runEvaluationForTarget(
              followUp.target,
              followUp.activeMissions,
              currentMessages,
              followUp,
            );
          }
        }
        return;
      }

      if (!response.ok) {
        setLastDebugEval({
          evaluatedAt: Date.now(),
          messageId: target.id,
          messageVersion: target.version,
          targetText: target.text,
          hasCompletePostBoundaryContext,
          ranges,
          postBoundaryCount: contextList.length,
          results: [],
          error: `[${response.error.code}] ${response.error.message}`,
        });
        appendDebugLog('eval: 오류', `${response.error.code} — ${response.error.message}`);

        applyAction({
          type: 'APPLY_EVALUATION_ERROR',
          trigger, missionIds: activeMissions.map((mission) => mission.id),
          roomId: activeRoomId,
          messageId: target.id,
          messageVersion: target.version,
          error: response.error,
        });
        announce(`미션 판정 오류: ${response.error.message}`);
      }
    },
    [announce, appendDebugLog, applyAction],
  );

  const maybeEvaluateNextTarget = useCallback(
    (state: RoomMissionState, messages: ObservedMessage[]) => {
      if (!isHydratedRef.current) return;
      if (!currentRoomIdRef.current || state.roomId !== currentRoomIdRef.current) return;
      if (state.phase !== 'active' || state.isEvaluating) return;

      const activeMissions = getActiveMissions(state);
      if (activeMissions.length === 0) return;

      const nextEval = findNextEvaluationTarget(state, messages);
      const eligibleMissions = nextEval
        ? nextEval.activeMissions.filter((m) => !regeneratingMissionIdsRef.current.has(m.id))
        : [];
      if (!nextEval || eligibleMissions.length === 0) {
        // 디버그 패널에서 왜 자동 판정이 스킵되었는지 추적할 수 있도록 중복 없이 기록한다.
        const refMission = activeMissions[0]!;
        const { messages: postBoundary } = getPostBoundaryMessages(
          messages,
          refMission.boundaryMessageId,
          refMission.boundaryIndex,
        );
        let latestCharInPost: ObservedMessage | null = null;
        for (const msg of postBoundary) {
          if (msg.role === 'character') {
            latestCharInPost = msg;
          }
        }

        let skipEvent: string | null = null;
        let skipDetail = '';
        if (!latestCharInPost) {
          if (messages.some((m) => m.role === 'character')) {
            skipEvent = 'skip: 경계 이전';
            skipDetail = `경계(${refMission.boundaryMessageId ?? 'null'}/#${refMission.boundaryIndex}) 이후 캐릭터 답변 없음`;
          }
        } else if (!latestCharInPost.isFinalized) {
          skipEvent = 'skip: 스트리밍 중';
          skipDetail = `#${latestCharInPost.index} (${latestCharInPost.id}) 확정 대기 중`;
        } else if (
          state.lastEvaluatedMessageId === latestCharInPost.id &&
          state.lastEvaluatedMessageVersion >= latestCharInPost.version
        ) {
          skipEvent = 'skip: 이미 판정됨';
          skipDetail = `${latestCharInPost.id} v${latestCharInPost.version}`;
        } else if (
          state.pendingRetryTarget &&
          state.pendingRetryTarget.messageId === latestCharInPost.id &&
          state.pendingRetryTarget.messageVersion === latestCharInPost.version
        ) {
          skipEvent = 'skip: 재시도 대기 중';
          skipDetail = `${latestCharInPost.id} v${latestCharInPost.version}`;
        }

        if (skipEvent) {
          const sig = `${skipEvent}|${skipDetail}`;
          if (lastSkipLogSigRef.current !== sig) {
            lastSkipLogSigRef.current = sig;
            appendDebugLog(skipEvent, skipDetail);
          }
        }
        return;
      }

      // 동의 철회 상태에서는 외부 판정 요청을 시작하지 않는다.
      if (!statusRef.current.consent.granted) {
        const sig = `skip: 동의 미완료|${nextEval.target.id}`;
        if (lastSkipLogSigRef.current !== sig) {
          lastSkipLogSigRef.current = sig;
          appendDebugLog('skip: 동의 미완료', '외부 전송 동의가 없어 판정을 보류함');
        }
        return;
      }

      // 브라우저 재시작 등으로 세션 API 키가 비워졌다면 보드에서 재입력을 안내한다.
      if (!statusRef.current.hasApiKey) {
        const sig = `skip: API 키 없음|${nextEval.target.id}`;
        if (lastSkipLogSigRef.current !== sig) {
          lastSkipLogSigRef.current = sig;
          appendDebugLog('skip: API 키 없음', '세션 API 키가 비어 있어 재입력이 필요함');
        }
        applyAction({
          type: 'APPLY_EVALUATION_ERROR',
          roomId: state.roomId,
          trigger: nextEval.trigger,
          missionIds: eligibleMissions.map((mission) => mission.id),
          messageId: nextEval.target.id,
          messageVersion: nextEval.target.version,
          error: {
            code: 'MISSING_KEY',
            message: '브라우저 세션이 초기화되어 Gemini API 키를 다시 입력해야 해요.',
            retryable: true,
            requiresSettings: true,
          },
        });
        announce('브라우저 세션이 초기화되어 Gemini API 키를 다시 입력해야 해요.');
        return;
      }

      void runEvaluationForTarget(nextEval.target, eligibleMissions, messages, nextEval);
    },
    [announce, appendDebugLog, applyAction, runEvaluationForTarget],
  );

  const handleObservationSnapshot = useCallback(
    async (snapshot: ChatObservationSnapshot) => {
      const activeRoomId = currentRoomIdRef.current;
      if (!activeRoomId) return;

      // pingpong iframe 스냅샷은 반드시 현재 roomId와 일치해야 하며, 누락·불일치 시 즉시 폐기한다.
      if (snapshot.source === 'pingpong-frame') {
        if (!snapshot.roomId || snapshot.roomId !== activeRoomId) {
          return;
        }
        preferPingpongFrameRef.current = true;
      } else {
        if (preferPingpongFrameRef.current) {
          return;
        }
        if (snapshot.roomId && snapshot.roomId !== activeRoomId) {
          return;
        }
      }

      const previousMessages = messagesRef.current;
      messagesRef.current = snapshot.messages;
      setObservedState({
        source: snapshot.source,
        messages: snapshot.messages,
        isStreaming: snapshot.isStreaming,
        observedAt: snapshot.observedAt,
      });

      const lastMsg = snapshot.messages[snapshot.messages.length - 1];
      const snapSig = `${snapshot.source}:${snapshot.messages.length}:${snapshot.mutationKind}:${snapshot.isStreaming}:${lastMsg ? `${lastMsg.id}:v${lastMsg.version}:${lastMsg.isFinalized}` : 'empty'}`;
      if (lastSnapshotLogSigRef.current !== snapSig) {
        lastSnapshotLogSigRef.current = snapSig;
        appendDebugLog(
          'snapshot',
          `${snapshot.source}, ${snapshot.messages.length}건, kind=${snapshot.mutationKind}, streaming=${snapshot.isStreaming}`,
        );
      }

      // 스냅샷의 캐릭터 메타데이터가 더 최신이면 병합한다.
      if (snapshot.characterName || snapshot.characterAvatarUrl || snapshot.characterProfile) {
        setRoomContext((prev) => {
          const base = prev ?? extractHostRoomContext(document, window.location.href);
          if (!base) return prev;
          return {
            ...base,
            characterName:
              snapshot.characterName && snapshot.characterName !== '캐릭터'
                ? snapshot.characterName
                : base.characterName,
            characterAvatarUrl: snapshot.characterAvatarUrl ?? base.characterAvatarUrl,
            characterProfile: snapshot.characterProfile ?? base.characterProfile,
          };
        });
      }

      if (!isHydratedRef.current) {
        return;
      }

      const isHistoryMutation =
        snapshot.mutationKind === 'edit' ||
        snapshot.mutationKind === 'delete' ||
        snapshot.mutationKind === 'regenerate';

      const prevState = roomStateRef.current;
      const reduced = applyAction(
        {
          type: 'SYNC_TIMELINE',
          messages: snapshot.messages,
          previousMessages,
          mutationKind: snapshot.mutationKind,
          affectedMessageId: snapshot.affectedMessageId,
          deletedMessageIds: snapshot.deletedMessageIds,
        },
        { persist: false },
      );

      // 경계 이후 대화 변이(수정·재생성, 또는 판정 커서/평가 상태/달성을 바꾼 삭제)일 때만 에포크를 올려 늦은 응답을 폐기한다.
      if (
        isHistoryMutation &&
        (snapshot.mutationKind !== 'delete' ||
          reduced.state.isEvaluating !== prevState.isEvaluating ||
          reduced.state.lastEvaluatedMessageId !== prevState.lastEvaluatedMessageId ||
          Boolean(reduced.invalidatedAchievements && reduced.invalidatedAchievements.length > 0))
      ) {
        evalEpochRef.current += 1;
      }

      if (reduced.state !== prevState) {
        persistRoomState(reduced.state);
      }

      // 수정·삭제·재생성으로 기존 달성/판정이 무효화되면 저장소 무효화를 완료한 뒤 새 판정을 시작한다.
      if (reduced.invalidatedAchievements && reduced.invalidatedAchievements.length > 0) {
        let latestAchievements: AchievementRecord[] | null = null;
        for (const item of reduced.invalidatedAchievements) {
          const res = await sendRuntimeMessage({
            type: 'INVALIDATE_ACHIEVEMENT_BY_MESSAGE',
            roomId: activeRoomId,
            missionId: item.missionId,
            messageId: item.messageId,
            maxVersion: item.maxVersion > 0 ? item.maxVersion : undefined,
          });
          if (currentRoomIdRef.current !== activeRoomId) {
            return;
          }
          if (res.ok && res.type === 'ACHIEVEMENT_DELETED') {
            latestAchievements = res.achievements;
          }
        }
        if (latestAchievements) {
          achievementsRef.current = latestAchievements;
          setAchievements(latestAchievements);
          setStatus((prev) => ({ ...prev, achievementsCount: latestAchievements.length }));
        }
      }

      if (currentRoomIdRef.current !== activeRoomId) {
        return;
      }

      maybeEvaluateNextTarget(roomStateRef.current, messagesRef.current);
    },
    [appendDebugLog, applyAction, maybeEvaluateNextTarget, persistRoomState],
  );

  // 방 진입 및 전환 시 상태 복원, 격리, iframe 핸드셰이크 및 레이아웃 관찰 관리
  useEffect(() => {
    generationSeqRef.current += 1;
    evalEpochRef.current += 1;
    inFlightEvalKeyRef.current = null;
    preferPingpongFrameRef.current = false;
    messagesRef.current = [];
    isHydratedRef.current = false;
    lastSnapshotLogSigRef.current = '';
    lastSkipLogSigRef.current = '';

    setPopoverOpen(false);
    setActiveTab('missions');
    setConsentAction(null);
    regeneratingMissionIdsRef.current.clear();
    setRegeneratingMissionIds([]);
    setObservedState(EMPTY_OBSERVED_STATE);
    setDebugLogs([]);
    setLastDebugEval(null);

    if (!roomId) {
      const empty = createInitialRoomState('');
      roomStateRef.current = empty;
      setRoomState(empty);
      setRoomContext(null);
      observerRef.current?.stop();
      observerRef.current = null;
      return;
    }

    // 다른 방의 카드나 달성 배너가 잠깐이라도 비치지 않도록 즉시 새 방의 초기 상태로 비운다.
    const initial = createInitialRoomState(roomId);
    roomStateRef.current = initial;
    setRoomState(initial);
    setRoomContext(extractHostRoomContext(document, window.location.href));

    // 해당 방에 연결된 iframe에만 초기 스냅샷을 요청한다.
    void sendRuntimeMessage({
      type: 'REQUEST_FRAME_SNAPSHOT',
      roomId,
    });

    const observer = createZetaDomObserver({
      source: 'top-frame',
      doc: document,
      onSnapshot: (snapshot) => {
        void handleObservationSnapshot(snapshot);
      },
    });
    observerRef.current = observer;
    observer.reset(roomId);
    observer.start();

    let cancelled = false;
    void Promise.all([
      sendRuntimeMessage({ type: 'GET_STATUS' }),
      sendRuntimeMessage({ type: 'GET_ROOM_STATE', roomId }),
      sendRuntimeMessage({ type: 'GET_ACHIEVEMENTS' }),
    ]).then(([statusRes, roomRes, achRes]) => {
      if (cancelled || currentRoomIdRef.current !== roomId) return;

      if (statusRes.ok && statusRes.type === 'STATUS') {
        statusRef.current = statusRes.status;
        setStatus(statusRes.status);
      }

      let deletedIds: string[] = [];
      if (achRes.ok && achRes.type === 'ACHIEVEMENTS') {
        achievementsRef.current = achRes.achievements;
        setAchievements(achRes.achievements);
        deletedIds = achRes.deletedIds;
      }

      const rawRoomState =
        roomRes.ok && roomRes.type === 'ROOM_STATE' && isValidStoredRoomState(roomRes.roomState)
          ? roomRes.roomState
          : null;

      let hydrated: RoomMissionState;
      if (rawRoomState) {
        const hasActive = rawRoomState.missions.some((m) => m.status === 'active');
        const normalizedPhase =
          rawRoomState.phase === 'generating'
            ? rawRoomState.missions.length > 0
              ? hasActive
                ? ('active' as const)
                : ('completed' as const)
              : ('idle' as const)
            : rawRoomState.phase;
        hydrated = {
          ...rawRoomState,
          missions: rawRoomState.missions.map((item) => {
            const { contextIncompleteHold, ...mission } = item as RoomMissionItem & { contextIncompleteHold?: boolean };
            const legacy = contextIncompleteHold && rawRoomState.lastEvaluatedMessageId ? {
              messageId: rawRoomState.lastEvaluatedMessageId,
              messageVersion: rawRoomState.lastEvaluatedMessageVersion,
              reason: 'missing_history' as const,
            } : null;
            return { ...mission, contextHold: mission.contextHold ?? legacy };
          }),
          // 새로고침 시 이전 세션에서 멈춰 있던 로딩/판정 중 플래그를 정상화한다.
          isEvaluating: false,
          phase: normalizedPhase,
        };
      } else {
        hydrated = createInitialRoomState(roomId);
      }

      // 삭제된 달성 기록을 가리키는 축하 배너·미션 참조는 복원 시 정리해 되살아남을 방지한다.
      if (deletedIds.length > 0) {
        const refsToClear = new Set<string>();
        if (hydrated.celebrating && deletedIds.includes(hydrated.celebrating.achievementId)) {
          refsToClear.add(hydrated.celebrating.achievementId);
        }
        for (const mission of hydrated.missions) {
          if (mission.achievementId && deletedIds.includes(mission.achievementId)) {
            refsToClear.add(mission.achievementId);
          }
        }
        if (refsToClear.size > 0) {
          for (const deletedId of refsToClear) {
            hydrated = missionReducer(hydrated, {
              type: 'DELETE_ACHIEVEMENT_REF',
              achievementId: deletedId,
            }).state;
          }
          persistRoomState(hydrated);
        }
      }

      roomStateRef.current = hydrated;
      setRoomState(hydrated);
      isHydratedRef.current = true;

      // 이미 DOM에서 관찰된 메시지가 있다면 복원된 상태와 즉시 동기화하고 판정 대상을 확인한다.
      const latestMessages =
        messagesRef.current.length > 0 ? messagesRef.current : observer.getSnapshot().messages;
      if (latestMessages.length > 0) {
        messagesRef.current = latestMessages;
        setObservedState((prev) =>
          prev.messages.length > 0
            ? prev
            : {
                source: 'top-frame',
                messages: latestMessages,
                isStreaming: observer.getSnapshot().isStreaming,
                observedAt: Date.now(),
              },
        );
        const reduced = applyAction(
          {
            type: 'SYNC_TIMELINE',
            messages: latestMessages,
            mutationKind: 'none',
          },
          { persist: false },
        );
        if (reduced.state !== hydrated) {
          persistRoomState(reduced.state);
        }
        maybeEvaluateNextTarget(reduced.state, latestMessages);
      }
    });

    const handleResize = () => refreshHostContext();
    window.addEventListener('resize', handleResize);

    // 제타의 비동기 광고 배너(54px) 로드 및 헤더/iframe 크기 변화를 즉시 추적한다.
    const observedResizeTargets = new Set<Element>();
    const observedIframes = new Set<HTMLIFrameElement>();
    const resizeObserver =
      typeof ResizeObserver !== 'undefined'
        ? new ResizeObserver(() => {
            refreshHostContext();
          })
        : null;

    const handleIframeLoad = () => {
      if (cancelled || currentRoomIdRef.current !== roomId) return;
      refreshHostContext();
      void sendRuntimeMessage({
        type: 'REQUEST_FRAME_SNAPSHOT',
        roomId,
      });
    };

    const syncLayoutTargets = () => {
      if (resizeObserver) {
        const candidates: Array<Element | null> = [
          document.body,
          document.querySelector(SCENE_HEADER_SELECTOR),
          document.querySelector(PINGPONG_IFRAME_SELECTOR),
        ];
        for (const el of candidates) {
          if (el && !observedResizeTargets.has(el)) {
            resizeObserver.observe(el);
            observedResizeTargets.add(el);
          }
        }
      }

      const iframe = document.querySelector<HTMLIFrameElement>(PINGPONG_IFRAME_SELECTOR);
      if (iframe && !observedIframes.has(iframe)) {
        iframe.addEventListener('load', handleIframeLoad);
        observedIframes.add(iframe);
      }
    };

    syncLayoutTargets();

    // 호스트 페이지의 테마(light/dark), 상단 광고 배너 삽입, 헤더/iframe 마운트를 감지한다.
    const hostMutationObserver = new MutationObserver(() => {
      syncLayoutTargets();
      refreshHostContext();
    });
    hostMutationObserver.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['class', 'style', 'data-theme'],
    });
    if (document.body) {
      hostMutationObserver.observe(document.body, {
        attributes: true,
        attributeFilter: ['class', 'style', 'data-theme'],
        childList: true,
        subtree: false,
      });
    }

    // 방 진입 직후 비동기 광고 배너가 늦게 삽입되는 경우를 대비해 초기 6초간 레이아웃을 재동기화한다.
    const resyncStartedAt = Date.now();
    const layoutResyncInterval = window.setInterval(() => {
      if (cancelled || Date.now() - resyncStartedAt > INITIAL_LAYOUT_RESYNC_MS) {
        window.clearInterval(layoutResyncInterval);
        return;
      }
      syncLayoutTargets();
      refreshHostContext();
    }, INITIAL_LAYOUT_RESYNC_INTERVAL_MS);

    return () => {
      cancelled = true;
      observer.stop();
      if (observerRef.current === observer) {
        observerRef.current = null;
      }
      window.removeEventListener('resize', handleResize);
      window.clearInterval(layoutResyncInterval);
      resizeObserver?.disconnect();
      hostMutationObserver.disconnect();
      for (const iframe of observedIframes) {
        iframe.removeEventListener('load', handleIframeLoad);
      }
    };
  }, [
    roomId,
    applyAction,
    handleObservationSnapshot,
    maybeEvaluateNextTarget,
    persistRoomState,
    refreshHostContext,
    setConsentAction,
  ]);

  // Background 푸시 메시지(pingpong-frame 릴레이 & 설정 변경 알림) 구독
  useEffect(() => {
    const listener = (message: TabPushMessage) => {
      if (!message || typeof message !== 'object') return;
      if (message.type === 'STATUS_CHANGED') {
        statusRef.current = message.status;
        setStatus(message.status);
        return;
      }
      if (message.type === 'RELAY_FRAME_OBSERVATION') {
        const activeRoomId = currentRoomIdRef.current;
        // 이전 방에서 늦게 도착했거나 roomId가 없는 iframe 스냅샷은 철저히 차단한다.
        if (!activeRoomId || !message.snapshot?.roomId || message.snapshot.roomId !== activeRoomId) {
          return;
        }
        void handleObservationSnapshot(message.snapshot);
      }
    };

    chrome.runtime.onMessage.addListener(listener);
    return () => {
      chrome.runtime.onMessage.removeListener(listener);
    };
  }, [handleObservationSnapshot]);

  const generateMissionsForCurrentRoom = useCallback(async () => {
    const activeRoomId = currentRoomIdRef.current;
    if (!activeRoomId) return;

    const seq = ++generationSeqRef.current;
    regeneratingMissionIdsRef.current.clear();
    setRegeneratingMissionIds([]);
    applyAction({ type: 'START_GENERATING' }, { persist: false });

    const hostCtx = roomContextRef.current ?? extractHostRoomContext(document, window.location.href);
    const characterName = hostCtx?.characterName || '캐릭터';
    const characterProfile = hostCtx?.characterProfile;

    const currentMessages =
      messagesRef.current.length > 0
        ? messagesRef.current
        : (observerRef.current?.getSnapshot().messages ?? []);
    const finalized = currentMessages.filter((msg) => msg.isFinalized);
    const recentSource = finalized.length > 0 ? finalized : currentMessages;
    const recentMessages = recentSource
      .slice(-GEMINI_CONFIG.MAX_GENERATION_RECENT_MESSAGES)
      .map((msg) => ({
        role: msg.role,
        speakerName: msg.speakerName,
        text: msg.text,
      }));

    const completedMissions = achievementsRef.current
      .filter((item) => item.roomId === activeRoomId)
      .map((item) => item.missionDescription);

    const response = await sendRuntimeMessage({
      type: 'GENERATE_MISSIONS',
      roomId: activeRoomId,
      characterName,
      characterProfile,
      recentMessages,
      completedMissions,
    });

    if (currentRoomIdRef.current !== activeRoomId || generationSeqRef.current !== seq) {
      return;
    }

    if (response.ok && response.type === 'MISSIONS_GENERATED') {
      // 새 미션 3개가 확정되는 시점의 마지막 메시지를 경계로 고정해 이전 대화의 소급 판정을 막는다.
      evalEpochRef.current += 1;
      inFlightEvalKeyRef.current = null;
      lastSkipLogSigRef.current = '';
      setLastDebugEval(null);

      const latestMessages =
        messagesRef.current.length > 0
          ? messagesRef.current
          : (observerRef.current?.getSnapshot().messages ?? []);
      const sorted = [...latestMessages].sort((a, b) => a.index - b.index);
      const lastMsg = sorted[sorted.length - 1];
      const latestCtx =
        roomContextRef.current ?? extractHostRoomContext(document, window.location.href);

      applyAction({
        type: 'GENERATION_SUCCEEDED',
        candidates: response.candidates,
        characterName: latestCtx?.characterName || characterName,
        characterAvatarUrl: latestCtx?.characterAvatarUrl,
        boundaryMessageId: lastMsg ? lastMsg.id : null,
        boundaryIndex: lastMsg ? lastMsg.index : -1,
      });
      appendDebugLog(
        'gen: 완료',
        `${response.candidates.length}개 생성, boundary=${lastMsg ? `${lastMsg.id} (#${lastMsg.index})` : 'null (#-1)'}`,
      );
      announce('미션 3개가 바로 시작되었어요. 원하는 미션부터 도전해 보세요.');
      return;
    }

    if (!response.ok) {
      appendDebugLog('gen: 오류', `${response.error.code} — ${response.error.message}`);
      applyAction({ type: 'GENERATION_FAILED', error: response.error });
      announce(`미션 생성 오류: ${response.error.message}`);
    }
  }, [announce, appendDebugLog, applyAction]);

  const handleRegenerateMission = useCallback(
    async (targetMissionId: string) => {
      const activeRoomId = currentRoomIdRef.current;
      const seq = generationSeqRef.current;
      if (!activeRoomId) return;
      if (roomStateRef.current.phase === 'generating') return;

      // 동의·API 키 최신 상태를 확인한다.
      const statusRes = await sendRuntimeMessage({ type: 'GET_STATUS' });
      if (currentRoomIdRef.current !== activeRoomId || generationSeqRef.current !== seq) return;
      const currentState = roomStateRef.current;
      if (regeneratingMissionIdsRef.current.has(targetMissionId) ||
          !currentState.missions.some((m) => m.id === targetMissionId && m.status !== 'succeeded')) return;
      const freshStatus =
        statusRes.ok && statusRes.type === 'STATUS' ? statusRes.status : statusRef.current;
      statusRef.current = freshStatus;
      setStatus(freshStatus);

      if (!freshStatus.consent.granted || !freshStatus.hasApiKey) {
        setConsentAction(() => void handleRegenerateMission(targetMissionId));
        return;
      }

      regeneratingMissionIdsRef.current.add(targetMissionId);
      setRegeneratingMissionIds((prev) =>
        prev.includes(targetMissionId) ? prev : [...prev, targetMissionId],
      );

      // 현재 이 미션을 포함한 판정이 진행 중이라면 에포크를 올려 늦은 판정 응답이 교체 대상 미션에 적용되지 않게 한다.
      const wasEvaluatingTarget = Boolean(
        inFlightEvalKeyRef.current && inFlightEvalKeyRef.current.includes(targetMissionId),
      );
      if (wasEvaluatingTarget) {
        evalEpochRef.current += 1;
        inFlightEvalKeyRef.current = null;
      }

      const hostCtx =
        roomContextRef.current ?? extractHostRoomContext(document, window.location.href);
      const characterName = hostCtx?.characterName || '캐릭터';
      const characterProfile = hostCtx?.characterProfile;

      const currentMessages =
        messagesRef.current.length > 0
          ? messagesRef.current
          : (observerRef.current?.getSnapshot().messages ?? []);
      const finalized = currentMessages.filter((msg) => msg.isFinalized);
      const recentSource = finalized.length > 0 ? finalized : currentMessages;
      const recentMessages = recentSource
        .slice(-GEMINI_CONFIG.MAX_GENERATION_RECENT_MESSAGES)
        .map((msg) => ({
          role: msg.role,
          speakerName: msg.speakerName,
          text: msg.text,
        }));

      const completedMissions = achievementsRef.current
        .filter((item) => item.roomId === activeRoomId)
        .map((item) => item.missionDescription);
      const excludeMissions = currentState.missions.map((m) => m.description);

      const response = await sendRuntimeMessage({
        type: 'GENERATE_MISSIONS',
        roomId: activeRoomId,
        characterName,
        characterProfile,
        recentMessages,
        completedMissions,
        count: 1,
        excludeMissions,
      });

      if (currentRoomIdRef.current !== activeRoomId || generationSeqRef.current !== seq) {
        return;
      }
      regeneratingMissionIdsRef.current.delete(targetMissionId);
      setRegeneratingMissionIds((prev) => prev.filter((id) => id !== targetMissionId));

      // 동시에 교체한 다른 카드가 요청 후 먼저 같은 설명을 받았을 수 있다.
      const candidate = response.ok && response.type === 'MISSIONS_GENERATED' ? response.candidates[0] : null;
      const latestDescriptions = [
        ...roomStateRef.current.missions.map((m) => m.description),
        ...achievementsRef.current.filter((a) => a.roomId === activeRoomId).map((a) => a.missionDescription),
      ];
      if (candidate && !hasDuplicateDescription(candidate.description, latestDescriptions)) {
        const latestMessages =
          messagesRef.current.length > 0
            ? messagesRef.current
            : (observerRef.current?.getSnapshot().messages ?? []);
        const sorted = [...latestMessages].sort((a, b) => a.index - b.index);
        const lastMsg = sorted[sorted.length - 1];
        const latestCtx =
          roomContextRef.current ?? extractHostRoomContext(document, window.location.href);

        // 진행 중이던 판정에 교체 대상 미션이 포함되어 있었다면 늦은 응답이 엉뚱한 슬롯에 섞이지 않도록 에포크를 갱신한다.
        const evaluatingWithTarget = Boolean(
          inFlightEvalKeyRef.current && inFlightEvalKeyRef.current.includes(targetMissionId),
        );
        if (evaluatingWithTarget) {
          evalEpochRef.current += 1;
          inFlightEvalKeyRef.current = null;
        }

        const reduced = applyAction({
          type: 'REPLACE_MISSION',
          targetMissionId,
          candidate,
          characterName: latestCtx?.characterName || characterName,
          characterAvatarUrl: latestCtx?.characterAvatarUrl,
          boundaryMessageId: lastMsg ? lastMsg.id : null,
          boundaryIndex: lastMsg ? lastMsg.index : -1,
        });
        appendDebugLog(
          'gen: 개별 재생성',
          `${targetMissionId} 교체, boundary=${lastMsg ? `${lastMsg.id} (#${lastMsg.index})` : 'null (#-1)'}`,
        );
        announce('새 미션으로 바꿨어요.');

        // 교체로 인해 진행 중이던 평가가 끊겼고 다른 활성 미션의 미평가 답변이 남아 있다면 바로 재판정한다.
        if ((wasEvaluatingTarget || evaluatingWithTarget) && reduced.state.isEvaluating) {
          const cleared: RoomMissionState = { ...reduced.state, isEvaluating: false };
          roomStateRef.current = cleared;
          setRoomState(cleared);
        }
        maybeEvaluateNextTarget(roomStateRef.current, latestMessages);
        return;
      }

      const error = response.ok ? {
        code: 'INVALID_RESPONSE' as const,
        message: '다른 미션과 중복되거나 응답이 비어 있어요. 다시 시도해 주세요.',
        retryable: true,
      } : response.error;
      appendDebugLog('gen: 개별 재생성 오류', `${error.code} — ${error.message}`);
      // 교체 실패는 안내하되 기존 판정 오류의 재시도 경로를 덮어쓰지 않는다.
      if (!roomStateRef.current.pendingRetryTarget) {
        applyAction({ type: 'GENERATION_FAILED', error: { ...error, retryMissionId: targetMissionId } });
      }
      announce(`미션 재생성 오류: ${error.message}`);
      if (wasEvaluatingTarget && !inFlightEvalKeyRef.current) {
        const cleared = { ...roomStateRef.current, isEvaluating: false };
        roomStateRef.current = cleared;
        setRoomState(cleared);
      }
      maybeEvaluateNextTarget(roomStateRef.current, messagesRef.current);
    },
    [announce, appendDebugLog, applyAction, maybeEvaluateNextTarget, setConsentAction],
  );

  const handleRetryEvaluation = useCallback(async () => {
    const { error, pendingRetryTarget } = roomStateRef.current;
    if (!pendingRetryTarget && error?.retryMissionId) {
      await handleRegenerateMission(error.retryMissionId);
      return;
    }
    const seq = generationSeqRef.current;
    const statusRes = await sendRuntimeMessage({ type: 'GET_STATUS' });
    if (generationSeqRef.current !== seq || roomStateRef.current.error !== error) return;
    const freshStatus =
      statusRes.ok && statusRes.type === 'STATUS' ? statusRes.status : statusRef.current;
    statusRef.current = freshStatus;
    setStatus(freshStatus);

    if (!freshStatus.consent.granted || !freshStatus.hasApiKey) {
      setConsentAction(() => {
        if (roomStateRef.current.error === error) void handleRetryEvaluation();
      });
      return;
    }

    const state = roomStateRef.current;
    const activeMissions = getActiveMissions(state);

    // 생성 실패 오류(idle 상태, 미션 없음, 또는 pendingRetryTarget 없는 생성 오류)라면 미션 생성을 재시도한다.
    if (
      state.phase === 'idle' ||
      state.missions.length === 0 ||
      (!state.pendingRetryTarget && state.error !== null)
    ) {
      void generateMissionsForCurrentRoom();
      return;
    }

    if (state.phase !== 'active' || activeMissions.length === 0) {
      applyAction({ type: 'CLEAR_ERROR' });
      return;
    }

    const currentMessages =
      messagesRef.current.length > 0
        ? messagesRef.current
        : (observerRef.current?.getSnapshot().messages ?? []);

    const next = findNextEvaluationTarget({ ...state, pendingRetryTarget: null }, currentMessages);
    if (!next) return;
    const retry = state.pendingRetryTarget;
    if (regeneratingMissionIdsRef.current.size > 0) return;
    if (retry && (retry.messageId !== next.target.id || retry.messageVersion !== next.target.version ||
      (retry.trigger && retry.trigger !== next.trigger))) return;
    const ids = retry?.missionIds;
    const missions = next.activeMissions.filter((m) => !ids || ids.includes(m.id));
    if (missions.length) void runEvaluationForTarget(next.target, missions, currentMessages, next);
  }, [applyAction, generateMissionsForCurrentRoom, handleRegenerateMission, runEvaluationForTarget, setConsentAction]);

  const handleStartOrReroll = useCallback(
    async (options?: { forceReroll?: boolean }) => {
      setConsentError(null);

      // 외부 요청 전에 최신 동의·API 키 상태를 백그라운드에서 재확인한다.
      const seq = generationSeqRef.current;
      const statusRes = await sendRuntimeMessage({ type: 'GET_STATUS' });
      if (generationSeqRef.current !== seq) return;
      const freshStatus =
        statusRes.ok && statusRes.type === 'STATUS' ? statusRes.status : statusRef.current;
      statusRef.current = freshStatus;
      setStatus(freshStatus);

      if (!freshStatus.consent.granted || !freshStatus.hasApiKey) {
        setConsentAction(() => void handleStartOrReroll(options));
        return;
      }

      setActiveTab('missions');
      setPopoverOpen(true);

      const currentState = roomStateRef.current;
      if (!options?.forceReroll && getActiveMissions(currentState).length > 0) {
        return;
      }

      void generateMissionsForCurrentRoom();
    },
    [generateMissionsForCurrentRoom, setConsentAction],
  );

  const handleTogglePopover = useCallback(async () => {
    if (popoverOpen) {
      setPopoverOpen(false);
      return;
    }

    setConsentError(null);
    const state = roomStateRef.current;

    // 이미 미션이 있거나 생성 중이거나 표시할 오류가 있으면 팝오버를 즉시 미션 탭으로 연다.
    if (state.missions.length > 0 || state.phase === 'generating' || state.error !== null) {
      setActiveTab('missions');
      setPopoverOpen(true);
      return;
    }

    // 미션이 없는 초기 진입: 동의/API 키를 먼저 확인한다.
    const seq = generationSeqRef.current;
    const statusRes = await sendRuntimeMessage({ type: 'GET_STATUS' });
    if (generationSeqRef.current !== seq) return;
    const freshStatus =
      statusRes.ok && statusRes.type === 'STATUS' ? statusRes.status : statusRef.current;
    statusRef.current = freshStatus;
    setStatus(freshStatus);

    if (!freshStatus.consent.granted || !freshStatus.hasApiKey) {
      setConsentAction(() => void handleStartOrReroll());
      return;
    }

    setActiveTab('missions');
    setPopoverOpen(true);

    if (roomStateRef.current.phase === 'idle' && roomStateRef.current.missions.length === 0) {
      void generateMissionsForCurrentRoom();
    }
  }, [generateMissionsForCurrentRoom, handleStartOrReroll, popoverOpen, setConsentAction]);

  const handleAcceptConsent = useCallback(async () => {
    const action = consentActionRef.current;
    if (!action) return;
    setConsentBusy(true);
    setConsentError(null);
    const res = await sendRuntimeMessage({ type: 'SET_CONSENT', granted: true });
    if (action !== consentActionRef.current || currentRoomIdRef.current !== roomId) return;
    setConsentBusy(false);

    if (!res.ok || res.type !== 'CONSENT_UPDATED') {
      setConsentError(
        !res.ok ? res.error.message : '동의 상태를 저장하지 못했어요. 다시 시도해 주세요.',
      );
      return;
    }

    const updatedStatus: ExtensionStatusSummary = {
      ...statusRef.current,
      consent: res.consent,
    };
    statusRef.current = updatedStatus;
    setStatus(updatedStatus);

    if (updatedStatus.hasApiKey) resumeConsentAction();
    // API 키가 아직 없다면 모달을 유지해 키 입력 안내 단계로 자연스럽게 전환한다.
  }, [resumeConsentAction, roomId]);

  const handleRecheckKey = useCallback(async () => {
    const action = consentActionRef.current;
    if (!action) return;
    setConsentBusy(true);
    setConsentError(null);
    const res = await sendRuntimeMessage({ type: 'GET_STATUS' });
    if (action !== consentActionRef.current || currentRoomIdRef.current !== roomId) return;
    setConsentBusy(false);

    if (res.ok && res.type === 'STATUS') {
      statusRef.current = res.status;
      setStatus(res.status);
      if (res.status.consent.granted && res.status.hasApiKey) {
        resumeConsentAction();
        return;
      }
    }

    setConsentError('아직 API 키가 확인되지 않았어요. 설정 페이지에서 키를 저장한 뒤 다시 눌러 주세요.');
  }, [resumeConsentAction, roomId]);

  const handleOpenSettings = useCallback(() => {
    void sendRuntimeMessage({ type: 'OPEN_OPTIONS_PAGE' });
  }, []);

  const handleOpenHistoryTab = useCallback(() => {
    setActiveTab('history');
    setPopoverOpen(true);
    void refreshAchievements();
  }, [refreshAchievements]);

  const handleSelectTab = useCallback(
    (tab: PopoverTab) => {
      setActiveTab(tab);
      if (tab === 'history') {
        void refreshAchievements();
      }
    },
    [refreshAchievements],
  );

  const handleDeleteAchievement = useCallback(
    async (achievementId: string) => {
      const res = await sendRuntimeMessage({ type: 'DELETE_ACHIEVEMENT', achievementId });
      if (res.ok && res.type === 'ACHIEVEMENT_DELETED') {
        achievementsRef.current = res.achievements;
        setAchievements(res.achievements);
        setStatus((prev) => ({ ...prev, achievementsCount: res.achievements.length }));
        // 축하 배너나 미션 항목이 삭제된 기록을 참조 중이면 방 상태에서도 안전하게 정리한다.
        applyAction({ type: 'DELETE_ACHIEVEMENT_REF', achievementId });
        announce('달성 기록을 삭제했어요.');
      }
    },
    [announce, applyAction],
  );

  const handleForceReevaluate = useCallback(async () => {
    const seq = generationSeqRef.current;
    const statusRes = await sendRuntimeMessage({ type: 'GET_STATUS' });
    if (generationSeqRef.current !== seq) return;
    const freshStatus =
      statusRes.ok && statusRes.type === 'STATUS' ? statusRes.status : statusRef.current;
    statusRef.current = freshStatus;
    setStatus(freshStatus);

    if (!freshStatus.consent.granted || !freshStatus.hasApiKey) {
      setConsentAction(() => void handleForceReevaluate());
      return;
    }

    const state = roomStateRef.current;
    const activeMissions = getActiveMissions(state);
    if (state.phase !== 'active' || activeMissions.length === 0) {
      appendDebugLog('manual: 재판정 불가', '진행 중인 미션이 없음');
      return;
    }

    const currentMessages =
      messagesRef.current.length > 0
        ? messagesRef.current
        : (observerRef.current?.getSnapshot().messages ?? []);

    const next = findNextEvaluationTarget({
      ...state, lastEvaluatedMessageId: null, pendingRetryTarget: null,
    }, currentMessages);
    if (!next) {
      appendDebugLog('manual: 재판정 불가', '미션 시작 후 확정된 캐릭터 답변이 없음');
      return;
    }
    appendDebugLog('manual: 즉시 재판정', `${next.target.id} v${next.target.version}`);
    void runEvaluationForTarget(next.target, next.activeMissions, currentMessages, { force: true });
  }, [appendDebugLog, runEvaluationForTarget, setConsentAction]);

  const handleTabListKeyDown = useCallback(
    (event: React.KeyboardEvent<HTMLDivElement>) => {
      if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
      const visibleTabs: PopoverTab[] = status.debugMode
        ? ['missions', 'history', 'debug']
        : ['missions', 'history'];
      const currentIdx = visibleTabs.indexOf(activeTab);
      if (currentIdx === -1) return;

      event.preventDefault();
      const delta = event.key === 'ArrowRight' ? 1 : -1;
      const nextTab = visibleTabs[(currentIdx + delta + visibleTabs.length) % visibleTabs.length]!;
      handleSelectTab(nextTab);
      requestAnimationFrame(() => {
        const nextBtn = popoverRef.current?.querySelector<HTMLElement>(
          `[data-testid="zsm-tab-${nextTab}"]`,
        );
        nextBtn?.focus({ preventScroll: true });
      });
    },
    [activeTab, handleSelectTab, status.debugMode],
  );

  // 채팅방이 아닌 페이지(홈, 검색 등)에서는 UI를 렌더링하지 않는다.
  if (!roomId) {
    return null;
  }

  const theme = roomContext?.theme ?? 'dark';
  const headerBottomPx = Math.max(0, Math.min(roomContext?.headerBottomPx ?? 56, 200));
  const dockStyle: React.CSSProperties & Record<string, string> = {
    '--zsm-header-bottom': `${headerBottomPx}px`,
  };
  if (roomContext?.chatColumnRect && roomContext.chatColumnRect.width >= 260) {
    const viewportWidth = window.innerWidth;
    const dockWidth = Math.max(
      240,
      Math.min(Math.round(roomContext.chatColumnRect.width), 768, viewportWidth - 24),
    );
    const dockLeft = Math.max(
      12,
      Math.min(Math.round(roomContext.chatColumnRect.left), viewportWidth - dockWidth - 12),
    );
    dockStyle['--zsm-dock-left'] = `${dockLeft}px`;
    dockStyle['--zsm-dock-width'] = `${dockWidth}px`;
  }

  const activeMissionsCount = getActiveMissions(roomState).length;
  const succeededMissionsCount = roomState.missions.filter((m) => m.status === 'succeeded').length;
  const hasActiveMission = activeMissionsCount > 0;
  const showCelebration = roomState.celebrating !== null;
  const isBusy = roomState.phase === 'generating' || roomState.isEvaluating;

  return (
    <div className="zsm-overlay-root" data-theme={theme} style={dockStyle}>
      {/* 스크린리더용 상태 변경 라이브 리전 */}
      <div className="zsm-sr-only" role="status" aria-live="polite" aria-atomic="true">
        {announcement}
      </div>

      <div className="zsm-top-dock">
        <EntryBar
          popoverOpen={popoverOpen}
          isBusy={isBusy}
          hasError={roomState.error !== null}
          isCelebrating={showCelebration}
          activeCount={activeMissionsCount}
          succeededCount={succeededMissionsCount}
          totalMissions={roomState.missions.length}
          onTogglePopover={() => void handleTogglePopover()}
        />

        {showCelebration && (
          <CelebrationBanner
            roomState={roomState}
            remainingActiveCount={activeMissionsCount}
            onOpenHistory={handleOpenHistoryTab}
            onStartNewSet={() => void handleStartOrReroll({ forceReroll: true })}
            onDismiss={() => applyAction({ type: 'DISMISS_CELEBRATION' })}
          />
        )}

        {popoverOpen && (
          <section
            ref={popoverRef}
            id="zsm-popover"
            className={`zsm-popover${showCelebration ? ' zsm-popover--with-celebration' : ''}`}
            data-testid="zsm-popover"
            role="dialog"
            aria-label="미션 패널"
            tabIndex={-1}
            onKeyDown={(event) => {
              if (event.key !== 'Escape' || event.defaultPrevented || event.nativeEvent.isComposing || consentModalOpen) return;
              event.preventDefault();
              event.stopPropagation();
              closePopoverAndRestoreFocus();
            }}
          >
            <header className="zsm-popover-header">
              <div
                className="zsm-tab-bar"
                role="tablist"
                aria-label="미션 패널 탭"
                onKeyDown={handleTabListKeyDown}
              >
                <button
                  type="button"
                  role="tab"
                  id="zsm-tab-missions"
                  aria-selected={activeTab === 'missions'}
                  aria-controls="zsm-tabpanel-missions"
                  tabIndex={activeTab === 'missions' ? 0 : -1}
                  className={`zsm-tab-btn${activeTab === 'missions' ? ' zsm-tab-btn--active' : ''}`}
                  data-testid="zsm-tab-missions"
                  onClick={() => handleSelectTab('missions')}
                >
                  미션
                </button>

                <button
                  type="button"
                  role="tab"
                  id="zsm-tab-history"
                  aria-selected={activeTab === 'history'}
                  aria-controls="zsm-tabpanel-history"
                  tabIndex={activeTab === 'history' ? 0 : -1}
                  className={`zsm-tab-btn${activeTab === 'history' ? ' zsm-tab-btn--active' : ''}`}
                  data-testid="zsm-tab-history"
                  onClick={() => handleSelectTab('history')}
                >
                  <span>기록</span>
                  {achievements.length > 0 && (
                    <span className="zsm-count-badge">{achievements.length}</span>
                  )}
                </button>

                {status.debugMode && (
                  <button
                    type="button"
                    role="tab"
                    id="zsm-tab-debug"
                    aria-selected={activeTab === 'debug'}
                    aria-controls="zsm-tabpanel-debug"
                    tabIndex={activeTab === 'debug' ? 0 : -1}
                    className={`zsm-tab-btn${activeTab === 'debug' ? ' zsm-tab-btn--active' : ''}`}
                    data-testid="zsm-tab-debug"
                    onClick={() => handleSelectTab('debug')}
                  >
                    디버그
                  </button>
                )}
              </div>

              <button
                type="button"
                className="zsm-icon-btn"
                data-testid="zsm-popover-close"
                aria-label="닫기"
                onClick={closePopoverAndRestoreFocus}
              >
                <svg width="13" height="13" viewBox="0 0 24 24" fill="none" aria-hidden="true">
                  <path
                    d="M6 6L18 18M18 6L6 18"
                    stroke="currentColor"
                    strokeWidth="2"
                    strokeLinecap="round"
                  />
                </svg>
              </button>
            </header>

            <div
              className="zsm-popover-body"
              role="tabpanel"
              id={`zsm-tabpanel-${activeTab}`}
              aria-labelledby={`zsm-tab-${activeTab}`}
            >
              {activeTab === 'missions' && (
                <ActiveMissionCard
                  roomState={roomState}
                  regeneratingMissionIds={regeneratingMissionIds}
                  onGenerate={() => void handleStartOrReroll()}
                  onRevealHint={(missionId) => {
                    applyAction({ type: 'REVEAL_HINT', missionId });
                    announce('미션 힌트를 열었어요.');
                  }}
                  onRegenerateMission={(missionId) => {
                    void handleRegenerateMission(missionId);
                  }}
                  onReroll={() => void handleStartOrReroll({ forceReroll: true })}
                  onRetry={() => void handleRetryEvaluation()}
                  onOpenSettings={handleOpenSettings}
                />
              )}

              {activeTab === 'history' && (
                <HistoryPanel
                  achievements={achievements}
                  hasActiveMission={hasActiveMission}
                  onDelete={(id) => void handleDeleteAchievement(id)}
                  onStartMission={() => void handleStartOrReroll()}
                />
              )}

              {activeTab === 'debug' && status.debugMode && (
                <DebugPanel
                  roomId={roomId}
                  source={observedState.source}
                  messages={observedState.messages}
                  isStreaming={observedState.isStreaming}
                  roomState={roomState}
                  lastDebugEval={lastDebugEval}
                  debugLogs={debugLogs}
                  onForceReevaluate={() => void handleForceReevaluate()}
                />
              )}
            </div>
          </section>
        )}
      </div>

      <ConsentModal
        isOpen={consentModalOpen}
        consentGranted={status.consent.granted}
        hasApiKey={status.hasApiKey}
        isBusy={consentBusy}
        errorMessage={consentError}
        shadowRoot={shadowRoot}
        onAcceptConsent={() => void handleAcceptConsent()}
        onDecline={() => setConsentAction(null)}
        onOpenSettings={handleOpenSettings}
        onRecheckKey={() => void handleRecheckKey()}
      />
    </div>
  );
}
