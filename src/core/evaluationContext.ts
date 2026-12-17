import { GEMINI_CONFIG } from '../shared/config';
import type {
  ContextIssue, EvaluationMessage, MissionEvaluationContext, ObservedMessage, RoomMissionItem,
} from '../shared/types';
import { getPostBoundaryMessages, hasCompleteMissionContextInWindow } from './turnCounter';

export function prepareEvaluationContext({
  messages, target, missions, hasCompleteDomHistory = true,
}: {
  messages: ObservedMessage[];
  target: ObservedMessage;
  missions: RoomMissionItem[];
  hasCompleteDomHistory?: boolean;
}) {
  const throughTarget = messages.filter((msg) => msg.index <= target.index);
  const histories = missions.map((mission) => {
    const post = getPostBoundaryMessages(
      throughTarget, mission.boundaryMessageId, mission.boundaryIndex, mission.verifiedCleanMessageId,
    );
    return { mission, complete: post.hasCompleteContext && hasCompleteDomHistory,
      history: post.messages };
  });
  // 각 경계 이후 목록은 같은 답변으로 끝나므로 가장 긴 목록이 공통 대화다.
  const common = histories.reduce<ObservedMessage[]>((longest, { history }) =>
    history.length > longest.length ? history : longest, []);
  const sent: EvaluationMessage[] = [];
  let remaining: number = GEMINI_CONFIG.MAX_EVALUATION_CONTEXT_CHARS;
  for (let i = common.length - 1; i >= 0 && sent.length < GEMINI_CONFIG.MAX_EVALUATION_CONTEXT_MESSAGES; i--) {
    const { id, role, speakerName, text } = common[i]!;
    if (text.length > remaining) break;
    remaining -= text.length;
    sent.unshift({ id, role, speakerName, text, isTarget: id === target.id });
  }

  const sentMessageIds = new Set(sent.map((msg) => msg.id));
  const byMissionId: Record<string, MissionEvaluationContext> = {};
  const tooLong = target.text.length > GEMINI_CONFIG.MAX_EVALUATION_CONTEXT_CHARS;
  for (const { mission, history, complete } of histories) {
    const firstMessageNumber = Math.max(1, sent.length - history.length + 1);
    const preceding = history.slice(0, -1).reverse().find((msg) => msg.role !== 'narrator');
    let issue: ContextIssue | undefined;
    if (tooLong) issue = 'message_too_long';
    else if (!complete) issue = 'missing_history';
    else if (preceding?.role !== 'user') issue = 'missing_user';
    else if (!sentMessageIds.has(preceding.id) || !hasCompleteMissionContextInWindow({
      ...mission, messages, targetIndex: target.index, sentMessageIds,
    })) issue = 'window_limit';
    byMissionId[mission.id] = { firstMessageNumber, complete: !issue, issue };
  }
  return { messages: sent, byMissionId, tooLong };
}
