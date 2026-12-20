import type { EvaluationMessage, MissionEvaluationContext } from './types';
import type {
  AchievementRecord,
  AppError,
  BatchEvaluationResult,
  ChatObservationSnapshot,
  ExtensionStatusSummary,
  MissionCandidate,
  ObservedMessage,
  RoomMissionItem,
  RoomMissionState,
  UserConsentState,
} from './types';

/**
 * Content Script / Options / Popup <-> Background Service Worker 간 메시지 프로토콜.
 * 보안 경계: API 키 문자열은 절대 Content Script로 내려보내지 않으며,
 * SET_API_KEY / CLEAR_API_KEY는 확장 신뢰 페이지(Options/Popup)에서만 허용한다.
 */
export type ExtensionRequest =
  | { type: 'GET_STATUS' }
  | { type: 'FRAME_READY' }
  | { type: 'SET_CONSENT'; granted: boolean }
  | { type: 'SET_DEBUG_MODE'; enabled: boolean }
  | { type: 'SET_API_KEY'; apiKey: string }
  | { type: 'CLEAR_API_KEY' }
  | { type: 'OPEN_OPTIONS_PAGE' }
  | { type: 'GET_ROOM_STATE'; roomId: string }
  | { type: 'SAVE_ROOM_STATE'; roomState: RoomMissionState }
  | { type: 'GET_ACHIEVEMENTS' }
  | { type: 'SAVE_ACHIEVEMENT'; achievement: AchievementRecord }
  | { type: 'DELETE_ACHIEVEMENT'; achievementId: string }
  | {
      type: 'INVALIDATE_ACHIEVEMENT_BY_MESSAGE';
      roomId: string;
      missionId: string;
      messageId: string;
      maxVersion?: number;
    }
  | {
      type: 'REQUEST_FRAME_SNAPSHOT';
      roomId: string;
    }
  | {
      type: 'GENERATE_MISSIONS';
      roomId: string;
      characterName: string;
      characterProfile?: string;
      recentMessages: Array<{ role: ObservedMessage['role']; speakerName?: string; text: string }>;
      completedMissions: string[];
      /** 생성할 미션 개수 (기본 3, 개별 미션 재생성 시 1) */
      count?: number;
      /** 현재 표시 중이거나 방금 교체하려는 미션 설명 목록 (중복 방지) */
      excludeMissions?: string[];
    }
  | {
      type: 'EVALUATE_MISSIONS';
      roomId: string;
      /** 동시에 판정할 활성 미션 목록 (1~3개) */
      missions: RoomMissionItem[];
      targetMessage: {
        id: string;
        version: number;
        text: string;
        speakerName?: string;
      };
      /** 미션 생성 경계 이후의 관련 대화(최신 확정 답변 포함) */
      postBoundaryMessages: EvaluationMessage[];
      hasCompletePostBoundaryContext: boolean;
      /** 미션별 경계 기준 문맥 완전성 맵 (개별 재생성·슬라이딩 윈도우 독립 판정용) */
      contextByMissionId: Record<string, MissionEvaluationContext>;
    }
  | {
      type: 'FRAME_OBSERVATION';
      snapshot: ChatObservationSnapshot;
    };

export type ExtensionResponse =
  | { ok: true; type: 'FRAME_ROOM'; roomId: string | null }
  | { ok: true; type: 'STATUS'; status: ExtensionStatusSummary }
  | { ok: true; type: 'CONSENT_UPDATED'; consent: UserConsentState }
  | { ok: true; type: 'DEBUG_MODE_UPDATED'; debugMode: boolean }
  | { ok: true; type: 'API_KEY_UPDATED'; hasApiKey: boolean }
  | { ok: true; type: 'OPTIONS_OPENED' }
  | { ok: true; type: 'ROOM_STATE'; roomState: RoomMissionState | null }
  | { ok: true; type: 'ROOM_STATE_SAVED' }
  | { ok: true; type: 'ACHIEVEMENTS'; achievements: AchievementRecord[]; deletedIds: string[] }
  | { ok: true; type: 'ACHIEVEMENT_SAVED'; achievements: AchievementRecord[] }
  | { ok: true; type: 'ACHIEVEMENT_DELETED'; achievements: AchievementRecord[]; deletedIds: string[] }
  | { ok: true; type: 'MISSIONS_GENERATED'; candidates: MissionCandidate[] }
  | { ok: true; type: 'MISSIONS_EVALUATED'; result: BatchEvaluationResult }
  | { ok: true; type: 'ACK' }
  | { ok: false; error: AppError };

/**
 * Background -> Content Script 푸시 이벤트.
 */
export type TabPushMessage =
  | {
      type: 'RELAY_FRAME_OBSERVATION';
      snapshot: ChatObservationSnapshot;
    }
  | {
      type: 'PINGPONG_PULL_SNAPSHOT';
      roomId: string;
    }
  | {
      type: 'STATUS_CHANGED';
      status: ExtensionStatusSummary;
    };
