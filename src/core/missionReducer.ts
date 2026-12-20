import type { EvaluationTrigger, MissionEvaluationContext } from '../shared/types';
import { prepareEvaluationContext } from './evaluationContext';
import type {
  AchievementRecord,
  AppError,
  BatchEvaluationResult,
  ChatObservationSnapshot,
  MissionCandidate,
  ObservedMessage,
  RoomMissionItem,
  RoomMissionPhase,
  RoomMissionState,
} from '../shared/types';
import { countTurnsAfterBoundary, getPostBoundaryMessages } from './turnCounter';

export interface InvalidatedAchievementRef {
  missionId: string;
  messageId: string;
  maxVersion: number;
}

export interface MissionReduceResult {
  state: RoomMissionState;
  /** 성공 판정 시 새로 기록할 기념 카드 목록 (한 배치에서 여러 미션이 동시 달성될 수 있다) */
  newAchievements?: AchievementRecord[];
  /** 수정·삭제·재생성으로 인해 무효화된 달성 기록의 식별자 목록 */
  invalidatedAchievements?: InvalidatedAchievementRef[];
}

export type MissionAction =
  | { type: 'START_GENERATING'; now?: number }
  | {
      type: 'GENERATION_SUCCEEDED';
      candidates: MissionCandidate[];
      characterName: string;
      characterAvatarUrl?: string;
      boundaryMessageId: string | null;
      boundaryIndex: number;
      now?: number;
    }
  | { type: 'GENERATION_FAILED'; error: NonNullable<RoomMissionState['error']>; now?: number }
  | { type: 'TOGGLE_COLLAPSE' }
  | { type: 'SET_COLLAPSED'; collapsed: boolean }
  | { type: 'REVEAL_HINT'; missionId: string }
  | {
      type: 'REPLACE_MISSION';
      targetMissionId: string;
      candidate: MissionCandidate;
      characterName: string;
      characterAvatarUrl?: string;
      boundaryMessageId: string | null;
      boundaryIndex: number;
      now?: number;
    }
  | { type: 'START_EVALUATION'; messageId: string; messageVersion: number; now?: number }
  | {
      type: 'APPLY_BATCH_EVALUATION_RESULT';
      result: BatchEvaluationResult;
      targetMessageText: string;
      turnsByMissionId: Record<string, number>;
      trigger?: EvaluationTrigger;
      contextByMissionId?: Record<string, MissionEvaluationContext>;
      now?: number;
    }
  | {
      type: 'APPLY_EVALUATION_ERROR';
      missionIds?: string[];
      trigger?: EvaluationTrigger;
      roomId: string;
      messageId: string;
      messageVersion: number;
      error: AppError;
      now?: number;
    }
  | { type: 'CLEAR_ERROR' }
  | { type: 'DISMISS_CELEBRATION' }
  | { type: 'DELETE_ACHIEVEMENT_REF'; achievementId: string; now?: number }
  | { type: 'RESET_TO_IDLE'; now?: number }
  | {
      type: 'SYNC_TIMELINE';
      messages: ObservedMessage[];
      /** 직전 스냅샷의 타임라인 (삭제 위치 판별 및 경계 재앵커링용) */
      previousMessages?: ObservedMessage[];
      mutationKind: ChatObservationSnapshot['mutationKind'];
      affectedMessageId?: string;
      /** 이번 삭제 스냅샷에서 실제로 제거된 메시지 ID 목록 */
      deletedMessageIds?: string[];
      now?: number;
    };

export function buildAchievementId(
  roomId: string,
  missionId: string,
  messageId: string,
  messageVersion: number,
): string {
  return `${roomId}:${missionId}:${messageId}:v${messageVersion}`;
}

export function createInitialRoomState(roomId: string, now = Date.now()): RoomMissionState {
  return {
    roomId,
    phase: 'idle',
    missions: [],
    collapsed: false,
    isEvaluating: false,
    lastEvaluatedMessageId: null,
    lastEvaluatedMessageVersion: 0,
    pendingRetryTarget: null,
    error: null,
    celebrating: null,
    updatedAt: now,
  };
}

export function missionReducer(
  state: RoomMissionState,
  action: MissionAction,
): MissionReduceResult {
  switch (action.type) {
    case 'START_GENERATING': {
      const now = action.now ?? Date.now();
      // 다시 뽑기 실패 시 기존 미션 목록으로 복구할 수 있도록 state.missions를 그대로 유지한다.
      return {
        state: {
          ...state,
          phase: 'generating',
          isEvaluating: false,
          pendingRetryTarget: null,
          error: null,
          updatedAt: now,
        },
      };
    }

    case 'GENERATION_SUCCEEDED': {
      const now = action.now ?? Date.now();
      const missions: RoomMissionItem[] = action.candidates.map((candidate, idx) => ({
        ...candidate,
        // 같은 후보가 다른 시점/슬롯에 다시 생성되어도 기록 중복 제거와 충돌하지 않도록 고유 ID를 부여한다.
        id: `${candidate.id}-${now}-${idx}`,
        roomId: state.roomId,
        characterName: action.characterName,
        characterAvatarUrl: action.characterAvatarUrl,
        boundaryMessageId: action.boundaryMessageId,
        boundaryIndex: action.boundaryIndex,
        startedAt: now,
        status: 'active',
        hintRevealed: false,
        lastVerdict: null,
        resolvedMessageId: null,
        resolvedMessageVersion: 0,
        achievementId: null,
        achievedReplyText: undefined,
        failureSummary: undefined,
        verifiedCleanMessageId: null,
        contextHold: null,
        elapsedTurns: 0,
      }));

      return {
        state: {
          ...state,
          phase: missions.length > 0 ? 'active' : 'idle',
          missions,
          collapsed: false,
          isEvaluating: false,
          celebrating: null,
          lastEvaluatedMessageId: null,
          lastEvaluatedMessageVersion: 0,
          pendingRetryTarget: null,
          error: null,
          updatedAt: now,
        },
      };
    }

    case 'GENERATION_FAILED': {
      const now = action.now ?? Date.now();
      // 다시 뽑기 오류 시 기존 미션 목록을 유지하고 활성 미션 유무에 따라 이전 단계로 복귀한다.
      if (state.missions.length > 0) {
        const restoredPhase: RoomMissionPhase = state.missions.some((m) => m.status === 'active')
          ? 'active'
          : 'completed';
        return {
          state: {
            ...state,
            phase: restoredPhase,
            error: action.error,
            updatedAt: now,
          },
        };
      }

      return {
        state: {
          ...state,
          phase: 'idle',
          error: action.error,
          updatedAt: now,
        },
      };
    }

    case 'TOGGLE_COLLAPSE': {
      return {
        state: {
          ...state,
          collapsed: !state.collapsed,
        },
      };
    }

    case 'SET_COLLAPSED': {
      if (state.collapsed === action.collapsed) {
        return { state };
      }
      return {
        state: {
          ...state,
          collapsed: action.collapsed,
        },
      };
    }

    case 'REVEAL_HINT': {
      let changed = false;
      const updatedMissions = state.missions.map((mission) => {
        if (mission.id === action.missionId && !mission.hintRevealed) {
          changed = true;
          return {
            ...mission,
            hintRevealed: true,
          };
        }
        return mission;
      });

      if (!changed) {
        return { state };
      }

      return {
        state: {
          ...state,
          missions: updatedMissions,
        },
      };
    }

    case 'REPLACE_MISSION': {
      const now = action.now ?? Date.now();
      const targetIndex = state.missions.findIndex((m) => m.id === action.targetMissionId);
      if (targetIndex === -1) {
        return { state };
      }

      const replacement: RoomMissionItem = {
        ...action.candidate,
        id: `${action.candidate.id}-${now}-${targetIndex}`,
        roomId: state.roomId,
        characterName: action.characterName,
        characterAvatarUrl: action.characterAvatarUrl,
        boundaryMessageId: action.boundaryMessageId,
        boundaryIndex: action.boundaryIndex,
        startedAt: now,
        status: 'active',
        hintRevealed: false,
        lastVerdict: null,
        resolvedMessageId: null,
        resolvedMessageVersion: 0,
        achievementId: null,
        achievedReplyText: undefined,
        failureSummary: undefined,
        verifiedCleanMessageId: null,
        contextHold: null,
        elapsedTurns: 0,
      };

      const updatedMissions = state.missions.map((mission, idx) =>
        idx === targetIndex ? replacement : mission,
      );

      const retry = state.pendingRetryTarget;
      const remainingIds = state.missions
        .filter((m) => m.status === 'active' && m.id !== action.targetMissionId &&
          (!retry?.missionIds || retry.missionIds.includes(m.id)))
        .map((m) => m.id);
      const pendingRetryTarget = retry && remainingIds.length
        ? { ...retry, missionIds: remainingIds } : null;
      const otherCardFailed = state.error?.retryMissionId &&
        state.error.retryMissionId !== action.targetMissionId;
      const nextCelebrating =
        state.celebrating?.missionId === action.targetMissionId ? null : state.celebrating;

      return {
        state: {
          ...state,
          phase: 'active',
          missions: updatedMissions,
          celebrating: nextCelebrating,
          pendingRetryTarget,
          error: pendingRetryTarget || otherCardFailed ? state.error : null,
          updatedAt: now,
        },
      };
    }

    case 'START_EVALUATION': {
      if (state.phase !== 'active' || !state.missions.some((m) => m.status === 'active')) {
        return { state };
      }
      const now = action.now ?? Date.now();
      return {
        state: {
          ...state,
          isEvaluating: true,
          error: state.error?.retryMissionId ? state.error : null,
          pendingRetryTarget: null,
          updatedAt: now,
        },
      };
    }

    case 'APPLY_BATCH_EVALUATION_RESULT': {
      const { result, targetMessageText, turnsByMissionId } = action;
      const now = action.now ?? Date.now();

      // 다른 방이거나 활성 상태가 아니면 늦게 도착한 판정 응답을 무시한다.
      if (result.roomId !== state.roomId || state.phase !== 'active') {
        return { state };
      }

      const sameTarget = state.lastEvaluatedMessageId === result.messageId;
      const recovering = action.trigger === 'context_recovered';
      if (recovering) {
        if (!sameTarget || state.lastEvaluatedMessageVersion !== result.messageVersion) return { state };
      } else if (sameTarget && state.lastEvaluatedMessageVersion >= result.messageVersion) {
        return { state };
      }

      const resultByMissionId = new Map(result.results.map((item) => [item.missionId, item]));
      const newAchievements: AchievementRecord[] = [];
      let firstNewCelebration: RoomMissionState['celebrating'] = null;

      const updatedMissions: RoomMissionItem[] = state.missions.map((mission) => {
        // 이미 달성·실패했거나 재생성으로 교체된 미션은 늦게 도착한 배치 결과에 영향받지 않는다.
        if (mission.status !== 'active') {
          return mission;
        }

        const item = resultByMissionId.get(mission.id);
        if (!item) {
          return mission;
        }

        const elapsedTurns = turnsByMissionId[mission.id] ?? mission.elapsedTurns;
        const context = action.contextByMissionId?.[mission.id];
        const missionHadCompleteContext = context?.complete === true;
        if (recovering && (!missionHadCompleteContext ||
            mission.contextHold?.messageId !== result.messageId ||
            mission.contextHold.messageVersion !== result.messageVersion)) return mission;
        const failureScores = item.scores.filter((s) => s.group === 'failure');
        const allFailuresVerifiedFalse = failureScores.length === mission.failureCriteria.length &&
          failureScores.every((s) => s.polarity === 'false');
        // 완전한 문맥으로 모든 금지 조건이 명확히 거짓(<= 0.10)으로 검증되었을 때만 검증 커서를 전진시킨다.
        const nextVerifiedCleanMessageId =
          missionHadCompleteContext && allFailuresVerifiedFalse
            ? result.messageId
            : (mission.verifiedCleanMessageId ?? null);

        if (item.verdict === 'success' && missionHadCompleteContext) {
          const achievementId = buildAchievementId(
            state.roomId,
            mission.id,
            result.messageId,
            result.messageVersion,
          );
          const achievement: AchievementRecord = {
            id: achievementId,
            roomId: state.roomId,
            missionId: mission.id,
            missionDescription: mission.description,
            characterName: mission.characterName,
            characterAvatarUrl: mission.characterAvatarUrl,
            achievedReply: targetMessageText,
            messageId: result.messageId,
            messageVersion: result.messageVersion,
            achievedAt: now,
            turnsTaken: elapsedTurns,
          };
          newAchievements.push(achievement);

          if (!firstNewCelebration) {
            firstNewCelebration = {
              achievementId,
              missionId: mission.id,
              missionDescription: mission.description,
              achievedReplyText: targetMessageText,
              turnsTaken: elapsedTurns,
            };
          }

          return {
            ...mission,
            status: 'succeeded',
            lastVerdict: 'success',
            resolvedMessageId: result.messageId,
            resolvedMessageVersion: result.messageVersion,
            achievementId,
            achievedReplyText: targetMessageText,
            failureSummary: undefined,
            verifiedCleanMessageId: nextVerifiedCleanMessageId,
            contextHold: null,
            elapsedTurns,
          };
        }

        if (item.verdict === 'failure') {
          return {
            ...mission,
            status: 'failed',
            lastVerdict: 'failure',
            resolvedMessageId: result.messageId,
            resolvedMessageVersion: result.messageVersion,
            failureSummary:
              item.reason ?? '설명에 명시된 금지 조건을 위반해 미션이 종료되었습니다.',
            contextHold: null,
            elapsedTurns,
          };
        }

        // 'invalid' 또는 'in_progress': 활성 상태를 유지하고 마지막 판정·검증 커서를 갱신한다.
        const held = !missionHadCompleteContext && item.verdict !== 'invalid';
        return {
          ...mission,
          lastVerdict: held ? 'in_progress' : item.verdict,
          verifiedCleanMessageId: nextVerifiedCleanMessageId,
          contextHold: held ? {
            messageId: result.messageId,
            messageVersion: result.messageVersion,
            reason: context?.issue ?? 'missing_history',
          } : null,
          elapsedTurns,
        };
      });

      if (updatedMissions.every((mission, index) => mission === state.missions[index])) return { state };
      const nextPhase: RoomMissionPhase = updatedMissions.some((m) => m.status === 'active')
        ? 'active'
        : 'completed';

      return {
        state: {
          ...state,
          phase: nextPhase,
          missions: updatedMissions,
          isEvaluating: false,
          lastEvaluatedMessageId: result.messageId,
          lastEvaluatedMessageVersion: result.messageVersion,
          pendingRetryTarget: null,
          // 교체 실패 후 대화를 이어가도 해당 카드가 달성되기 전까지 재시도할 수 있다.
          error: updatedMissions.some((m) => m.id === state.error?.retryMissionId && m.status !== 'succeeded')
            ? state.error : null,
          celebrating: firstNewCelebration ?? state.celebrating,
          updatedAt: now,
        },
        ...(newAchievements.length > 0 ? { newAchievements } : {}),
      };
    }

    case 'APPLY_EVALUATION_ERROR': {
      if (
        action.roomId !== state.roomId ||
        state.phase !== 'active' ||
        !state.missions.some((m) => m.status === 'active')
      ) {
        return { state };
      }

      const now = action.now ?? Date.now();
      return {
        state: {
          ...state,
          isEvaluating: false,
          error: action.error,
          pendingRetryTarget: {
            missionIds: action.missionIds,
            trigger: action.trigger,
            messageId: action.messageId,
            messageVersion: action.messageVersion,
          },
          updatedAt: now,
        },
      };
    }

    case 'CLEAR_ERROR': {
      if (state.error === null) {
        return { state };
      }
      return {
        state: {
          ...state,
          error: null,
        },
      };
    }

    case 'DISMISS_CELEBRATION': {
      if (state.celebrating === null) {
        return { state };
      }
      return {
        state: {
          ...state,
          celebrating: null,
        },
      };
    }

    case 'DELETE_ACHIEVEMENT_REF': {
      if (state.celebrating?.achievementId !== action.achievementId) {
        return { state };
      }
      const now = action.now ?? Date.now();
      return {
        state: {
          ...state,
          celebrating: null,
          updatedAt: now,
        },
      };
    }

    case 'RESET_TO_IDLE': {
      return {
        state: createInitialRoomState(state.roomId, action.now ?? Date.now()),
      };
    }

    case 'SYNC_TIMELINE': {
      if (
        state.missions.length === 0 ||
        (state.phase !== 'active' && state.phase !== 'completed')
      ) {
        return { state };
      }

      const now = action.now ?? Date.now();
      const isHistoryMutation =
        action.mutationKind === 'edit' ||
        action.mutationKind === 'delete' ||
        action.mutationKind === 'regenerate';

      const currentSorted = [...action.messages].sort((a, b) => a.index - b.index);
      const currentById = new Map(currentSorted.map((m) => [m.id, m]));
      const hasPrevTimeline =
        action.previousMessages !== undefined && action.previousMessages.length > 0;
      const prevSorted = hasPrevTimeline
        ? [...action.previousMessages!].sort((a, b) => a.index - b.index)
        : [];
      const prevPosById = new Map<string, number>();
      prevSorted.forEach((m, idx) => prevPosById.set(m.id, idx));

      const deletedIds =
        action.mutationKind === 'delete'
          ? action.deletedMessageIds && action.deletedMessageIds.length > 0
            ? action.deletedMessageIds
            : action.affectedMessageId
              ? [action.affectedMessageId]
              : []
          : [];
      const deletedSet = new Set(deletedIds);

      // 삭제 위치는 재인덱싱 전 목록에서, 수정·재생성 위치는 현재 목록에서 비교한다.
      const changedStrictlyAfter = (target: { messageId: string; messageVersion: number }) => {
        const message = currentById.get(target.messageId);
        if (!message || message.version !== target.messageVersion) return false;
        if (action.mutationKind === 'delete') {
          const position = prevPosById.get(target.messageId);
          return position !== undefined && deletedIds.length > 0 &&
            deletedIds.every((id) => (prevPosById.get(id) ?? -1) > position);
        }
        const affected = action.affectedMessageId && currentById.get(action.affectedMessageId);
        return Boolean(affected && affected.index > message.index);
      };

      const invalidatedAchievements: InvalidatedAchievementRef[] = [];
      let anyMissionChanged = false;
      let anyMissionAffectedByMutation = false;
      let anyActiveTimelineMutated = false;
      let preserveHeldCursor = false;
      let minDeletedPostPrevPos = Number.POSITIVE_INFINITY;
      let nextCelebrating = state.celebrating;

      const updatedMissions = state.missions.map((mission) => {
        // 1. 경계 동기화 및 재앵커링
        let nextBoundaryMessageId = mission.boundaryMessageId;
        let nextBoundaryIndex = mission.boundaryIndex;

        if (nextBoundaryMessageId !== null) {
          const liveBoundary = currentById.get(nextBoundaryMessageId);
          if (liveBoundary) {
            // 경계 이전 삭제로 Virtuoso가 재인덱싱한 경우 경계 인덱스를 최신 위치로 맞춘다.
            if (liveBoundary.index !== nextBoundaryIndex) {
              nextBoundaryIndex = liveBoundary.index;
            }
          } else if (
            action.mutationKind === 'delete' &&
            hasPrevTimeline &&
            (deletedSet.has(nextBoundaryMessageId) || prevPosById.has(nextBoundaryMessageId))
          ) {
            // 경계 메시지 자체가 삭제된 경우, 삭제 직전 경계 이전에 남아 있던 가장 마지막 메시지로 재앵커링한다.
            const prevBoundaryPos = prevPosById.get(nextBoundaryMessageId);
            if (prevBoundaryPos !== undefined) {
              let reanchored: ObservedMessage | null = null;
              for (let i = prevBoundaryPos - 1; i >= 0; i -= 1) {
                const candidate = prevSorted[i];
                if (candidate && currentById.has(candidate.id)) {
                  reanchored = currentById.get(candidate.id)!;
                  break;
                }
              }
              if (reanchored) {
                nextBoundaryMessageId = reanchored.id;
                nextBoundaryIndex = reanchored.index;
              } else {
                nextBoundaryMessageId = null;
                nextBoundaryIndex = -1;
              }
            }
          }
        }

        const boundaryChanged =
          nextBoundaryMessageId !== mission.boundaryMessageId ||
          nextBoundaryIndex !== mission.boundaryIndex;

        const { messages: postBoundary } = getPostBoundaryMessages(
          action.messages,
          nextBoundaryMessageId,
          nextBoundaryIndex,
        );
        const elapsedTurns = countTurnsAfterBoundary(
          action.messages,
          nextBoundaryMessageId,
          nextBoundaryIndex,
        );

        const postBoundaryIds = new Set(postBoundary.map((m) => m.id));
        const preBoundaryIds = new Set(
          action.messages.filter((m) => !postBoundaryIds.has(m.id)).map((m) => m.id),
        );

        // 2. 삭제 전 타임라인이 있는 경우, 삭제된 메시지들의 원래 위치(경계 이전 vs 경계 이후)를 판별한다.
        let prevBoundaryPosForDelete = -1;
        const deletedPostPrevPositions: number[] = [];
        let hasUnknownDeleteLocation = false;

        if (action.mutationKind === 'delete' && hasPrevTimeline) {
          if (mission.boundaryMessageId !== null) {
            const exactPrevPos = prevPosById.get(mission.boundaryMessageId);
            if (exactPrevPos !== undefined) {
              prevBoundaryPosForDelete = exactPrevPos;
            } else {
              for (let i = prevSorted.length - 1; i >= 0; i -= 1) {
                if (prevSorted[i]!.index <= mission.boundaryIndex) {
                  prevBoundaryPosForDelete = i;
                  break;
                }
              }
            }
          }

          if (deletedIds.length === 0) {
            hasUnknownDeleteLocation = true;
          } else {
            for (const delId of deletedIds) {
              const delPos = prevPosById.get(delId);
              if (delPos === undefined) {
                hasUnknownDeleteLocation = true;
              } else if (delPos > prevBoundaryPosForDelete) {
                deletedPostPrevPositions.push(delPos);
                if (delPos < minDeletedPostPrevPos) {
                  minDeletedPostPrevPos = delPos;
                }
              }
            }
          }
        }

        // 생성 시점의 boundaryIndex는 경계 이전 삭제로 인한 Virtuoso 재인덱싱으로 어긋날 수 있으므로
        // postBoundary 내 위치와 삭제 전 위치 정보를 기준으로 경계 이후 영향 여부를 판별한다.
        const affectedPosInPost = action.affectedMessageId
          ? postBoundary.findIndex((m) => m.id === action.affectedMessageId)
          : -1;
        const affectedIsKnownPreBoundary =
          action.affectedMessageId !== undefined && preBoundaryIds.has(action.affectedMessageId);

        const affectsPostBoundary =
          isHistoryMutation &&
          (action.mutationKind === 'delete' && hasPrevTimeline
            ? hasUnknownDeleteLocation || deletedPostPrevPositions.length > 0
            : action.affectedMessageId === undefined ||
              affectedPosInPost !== -1 ||
              (action.mutationKind === 'delete' && !affectedIsKnownPreBoundary));

        if (
          isHistoryMutation &&
          (mission.status === 'succeeded' || mission.status === 'failed') &&
          mission.resolvedMessageId !== null
        ) {
          const resolvedId = mission.resolvedMessageId;
          const resolvedPosInPost = postBoundary.findIndex((m) => m.id === resolvedId);
          const resolvedMsg =
            resolvedPosInPost !== -1 ? postBoundary[resolvedPosInPost] : undefined;

          const resolvedMissingOrVersionChanged =
            !resolvedMsg || resolvedMsg.version !== mission.resolvedMessageVersion;
          const affectedIsResolvedOrEarlierPostBoundary =
            action.affectedMessageId === resolvedId ||
            (affectedPosInPost !== -1 &&
              resolvedPosInPost !== -1 &&
              affectedPosInPost <= resolvedPosInPost);

          let postBoundaryDeletedAffectsResolved = false;
          if (action.mutationKind === 'delete') {
            if (hasPrevTimeline) {
              const prevResolvedPos = prevPosById.get(resolvedId);
              if (hasUnknownDeleteLocation || prevResolvedPos === undefined) {
                postBoundaryDeletedAffectsResolved =
                  hasUnknownDeleteLocation || deletedPostPrevPositions.length > 0;
              } else {
                // 이미 확정된 메시지(resolvedId) 자체 또는 그보다 앞선 경계 이후 메시지가 삭제된 경우만 무효화한다.
                postBoundaryDeletedAffectsResolved = deletedPostPrevPositions.some(
                  (delPos) => delPos <= prevResolvedPos,
                );
              }
            } else {
              // previousMessages 없이 호출된 경우를 위한 폴백: 마지막 평가 대상 삭제 시 이전 확정 미션 보호
              const deletedIsStrictlyAfterResolved =
                action.affectedMessageId !== undefined &&
                state.lastEvaluatedMessageId !== null &&
                action.affectedMessageId === state.lastEvaluatedMessageId &&
                resolvedId !== state.lastEvaluatedMessageId;
              postBoundaryDeletedAffectsResolved =
                !affectedIsKnownPreBoundary && !deletedIsStrictlyAfterResolved;
            }
          }

          const affectedUnknown =
            action.mutationKind !== 'delete' && action.affectedMessageId === undefined;

          const isResolvedMissionAffected =
            resolvedMissingOrVersionChanged ||
            affectedIsResolvedOrEarlierPostBoundary ||
            postBoundaryDeletedAffectsResolved ||
            affectedUnknown;

          if (isResolvedMissionAffected) {
            anyMissionAffectedByMutation = true;
            anyMissionChanged = true;

            if (mission.status === 'succeeded') {
              invalidatedAchievements.push({
                missionId: mission.id,
                messageId: resolvedId,
                maxVersion: mission.resolvedMessageVersion,
              });
              if (
                nextCelebrating &&
                (nextCelebrating.missionId === mission.id ||
                  (mission.achievementId !== null &&
                    nextCelebrating.achievementId === mission.achievementId))
              ) {
                nextCelebrating = null;
              }
            }

            return {
              ...mission,
              boundaryMessageId: nextBoundaryMessageId,
              boundaryIndex: nextBoundaryIndex,
              status: 'active' as const,
              lastVerdict: null,
              resolvedMessageId: null,
              resolvedMessageVersion: 0,
              achievementId: null,
              achievedReplyText: undefined,
              failureSummary: undefined,
              verifiedCleanMessageId: null,
              contextHold: null,
              elapsedTurns,
            };
          }

          if (boundaryChanged) {
            anyMissionChanged = true;
            return {
              ...mission,
              boundaryMessageId: nextBoundaryMessageId,
              boundaryIndex: nextBoundaryIndex,
            };
          }

          return mission;
        }

        if (mission.status === 'active') {
          if (affectsPostBoundary) {
            anyActiveTimelineMutated = true;
          }

          const hold = mission.contextHold;
          const strictlyLater = hold && changedStrictlyAfter(hold);
          if (strictlyLater && hold.messageId === state.lastEvaluatedMessageId &&
              hold.messageVersion === state.lastEvaluatedMessageVersion) {
            preserveHeldCursor = true;
          }
          const invalidate = affectsPostBoundary && !strictlyLater;
          const shouldClearVerdict = invalidate && mission.lastVerdict !== null;
          const shouldResetVerifiedClean = invalidate && Boolean(mission.verifiedCleanMessageId);
          const shouldClearContextHold = invalidate && Boolean(hold);
          if (
            boundaryChanged ||
            elapsedTurns !== mission.elapsedTurns ||
            shouldClearVerdict ||
            shouldResetVerifiedClean ||
            shouldClearContextHold
          ) {
            anyMissionChanged = true;
            return {
              ...mission,
              boundaryMessageId: nextBoundaryMessageId,
              boundaryIndex: nextBoundaryIndex,
              elapsedTurns,
              lastVerdict: shouldClearVerdict ? null : mission.lastVerdict,
              verifiedCleanMessageId: shouldResetVerifiedClean
                ? null
                : (mission.verifiedCleanMessageId ?? null),
              contextHold: shouldClearContextHold ? null : mission.contextHold,
            };
          }
        }

        return mission;
      });

      if (anyMissionAffectedByMutation || anyActiveTimelineMutated) {
        const preserveRetry = state.pendingRetryTarget && changedStrictlyAfter(state.pendingRetryTarget);
        const nextPhase: RoomMissionPhase = updatedMissions.some((m) => m.status === 'active')
          ? 'active'
          : 'completed';

        let nextLastEvaluatedId: string | null = null;
        let nextLastEvaluatedVersion = 0;

        // 보류 답변 뒤의 발화만 바뀌면 동일 답변을 새 답변으로 재판정하지 않는다.
        if (preserveHeldCursor && !anyMissionAffectedByMutation) {
          nextLastEvaluatedId = state.lastEvaluatedMessageId;
          nextLastEvaluatedVersion = state.lastEvaluatedMessageVersion;
        }

        // 경계 이후 꼬리 메시지만 삭제되었고 미션 무효화가 없으며, 남은 최신 확정 캐릭터 답변이
        // 이미 이전 판정에 포함되었던 시점 이하라면 불필요한 재판정을 막기 위해 커서를 해당 답변으로 되돌린다.
        if (
          action.mutationKind === 'delete' &&
          hasPrevTimeline &&
          !anyMissionAffectedByMutation &&
          Number.isFinite(minDeletedPostPrevPos) &&
          state.lastEvaluatedMessageId !== null
        ) {
          const prevLastEvalPos = prevPosById.get(state.lastEvaluatedMessageId);
          const activeRef = updatedMissions.find((m) => m.status === 'active');
          if (prevLastEvalPos !== undefined && activeRef) {
            const { messages: remainingPost } = getPostBoundaryMessages(
              action.messages,
              activeRef.boundaryMessageId,
              activeRef.boundaryIndex,
            );
            let latestRemainingChar: ObservedMessage | null = null;
            for (const msg of remainingPost) {
              if (msg.role === 'character' && msg.isFinalized) {
                latestRemainingChar = msg;
              }
            }
            if (latestRemainingChar) {
              const remainingPos = prevPosById.get(latestRemainingChar.id);
              if (
                remainingPos !== undefined &&
                remainingPos < minDeletedPostPrevPos &&
                remainingPos <= prevLastEvalPos
              ) {
                nextLastEvaluatedId = latestRemainingChar.id;
                nextLastEvaluatedVersion = latestRemainingChar.version;
              }
            }
          }
        }

        return {
          state: {
            ...state,
            phase: nextPhase,
            missions: updatedMissions,
            isEvaluating: false,
            lastEvaluatedMessageId: nextLastEvaluatedId,
            lastEvaluatedMessageVersion: nextLastEvaluatedVersion,
            pendingRetryTarget: preserveRetry ? state.pendingRetryTarget : null,
            error: preserveRetry || state.error?.retryMissionId ? state.error : null,
            celebrating: nextCelebrating,
            updatedAt: now,
          },
          ...(invalidatedAchievements.length > 0 ? { invalidatedAchievements } : {}),
        };
      }

      if (!anyMissionChanged) {
        return { state };
      }

      return {
        state: {
          ...state,
          missions: updatedMissions,
          updatedAt: now,
        },
      };
    }
  }
}

/**
 * 현재 방 상태와 타임라인을 비교해 다음에 자동 배치 판정할 최신 확정 캐릭터 답변과 활성 미션 목록을 찾는다.
 */
export function findNextEvaluationTarget(
  state: RoomMissionState,
  messages: ObservedMessage[],
): { target: ObservedMessage; activeMissions: RoomMissionItem[]; trigger: EvaluationTrigger } | null {
  if (state.phase !== 'active' || state.isEvaluating) {
    return null;
  }

  const activeMissions = state.missions.filter((m) => m.status === 'active');
  if (activeMissions.length === 0) {
    return null;
  }

  // 개별 미션 재생성으로 미션별 생성 경계가 다를 수 있으므로 각 미션의 경계 이후 메시지를 개별 확인한다.
  const postByMissionId = new Map<string, Set<string>>();
  let latestCharacterReply: ObservedMessage | null = null;

  for (const mission of activeMissions) {
    const { messages: postBoundary } = getPostBoundaryMessages(
      messages,
      mission.boundaryMessageId,
      mission.boundaryIndex,
    );
    postByMissionId.set(mission.id, new Set(postBoundary.map((m) => m.id)));

    for (const msg of postBoundary) {
      if (msg.role === 'character' && msg.isFinalized) {
        if (!latestCharacterReply || msg.index >= latestCharacterReply.index) {
          latestCharacterReply = msg;
        }
      }
    }
  }

  if (!latestCharacterReply) {
    return null;
  }

  // 통신 오류로 재시도 대기 중인 동일 메시지·버전은 사용자가 재시도할 때까지 자동 재호출하지 않는다.
  if (
    state.pendingRetryTarget !== null &&
    state.pendingRetryTarget.messageId === latestCharacterReply.id &&
    state.pendingRetryTarget.messageVersion === latestCharacterReply.version
  ) {
    return null;
  }

  // 최신 답변이 자신의 경계 이후에 속하는 활성 미션만 배치 판정에 포함해 소급 판정을 막는다.
  const targetId = latestCharacterReply.id;
  const eligibleMissions = activeMissions.filter((mission) =>
    postByMissionId.get(mission.id)?.has(targetId),
  );
  if (eligibleMissions.length === 0) {
    return null;
  }

  const target = latestCharacterReply;
  if (state.lastEvaluatedMessageId === target.id && state.lastEvaluatedMessageVersion >= target.version) {
    if (state.lastEvaluatedMessageVersion !== target.version) return null;
    const held = eligibleMissions.filter((m) => m.contextHold?.messageId === target.id &&
      m.contextHold.messageVersion === target.version);
    if (!held.length) return null;
    const context = prepareEvaluationContext({ messages, target, missions: held });
    const recovered = held.filter((m) => context.byMissionId[m.id]?.complete);
    return recovered.length ? { target, activeMissions: recovered, trigger: 'context_recovered' } : null;
  }

  return {
    trigger: 'new_reply',
    target: latestCharacterReply,
    activeMissions: eligibleMissions,
  };
}

export function isAchievementDeleted(achievementId: string, deletedIds: string[]): boolean {
  return deletedIds.includes(achievementId);
}
