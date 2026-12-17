import type { ObservedMessage } from '../shared/types';

function sortByTimelineOrder(messages: ObservedMessage[]): ObservedMessage[] {
  return [...messages].sort((a, b) => a.index - b.index);
}

/**
 * 미션 생성 경계(boundaryMessageId / boundaryIndex) 이후에 발생한 메시지와
 * 경계 이후 맥락을 확인할 수 있는지(hasCompleteContext)를 계산한다.
 *
 * 날짜 구분선도 index를 차지하므로 DOM 병합 단계에서 기록한 관찰 구간을 사용한다.
 */
export function getPostBoundaryMessages(
  messages: ObservedMessage[],
  boundaryMessageId: string | null,
  boundaryIndex: number,
  verifiedCleanMessageId?: string | null,
): { messages: ObservedMessage[]; hasCompleteContext: boolean } {
  const sorted = sortByTimelineOrder(messages);

  const boundaryPos = sorted.findIndex((msg) => msg.id === boundaryMessageId);
  const post = boundaryPos >= 0
    ? sorted.slice(boundaryPos + 1)
    : sorted.filter((msg) => msg.index > boundaryIndex);
  const anchor = sorted[sorted.length - post.length - 1];
  const first = post[0];
  const hasBoundary = boundaryMessageId === null || boundaryPos >= 0 ||
    Boolean(first && (anchor || first.index <= boundaryIndex + 1));
  // 이미 검증한 구간은 다시 전송할 필요가 없지만 커서부터 답변까지는 이어져야 한다.
  const cursor = post.slice(0, -1).find((msg) => msg.id === verifiedCleanMessageId);
  const from = cursor ?? anchor ?? first;
  const connected = from?.observedStart === post.at(-1)?.observedStart;
  return { messages: post, hasCompleteContext: hasBoundary && (!first || connected) };
}

/**
 * 미션 생성 이후 소요 턴 수를 계산한다.
 * - 사용자 발화 이후 확정된 캐릭터 답변 쌍을 1턴으로 센다.
 * - 같은 답변의 재생성(동일 turnGroupId)은 1턴으로 집계한다.
 * - 스트리밍 중인 미확정 답변이나, 경계 이후 사용자 발화 전의 캐릭터 메시지는 세지 않는다.
 */
export function countTurnsAfterBoundary(
  messages: ObservedMessage[],
  boundaryMessageId: string | null,
  boundaryIndex: number,
): number {
  const { messages: postBoundary } = getPostBoundaryMessages(
    messages,
    boundaryMessageId,
    boundaryIndex,
  );

  let latestUserMessageId: string | null = null;
  const countedTurnPairs = new Set<string>();

  for (const msg of postBoundary) {
    if (msg.role === 'user') {
      latestUserMessageId = msg.id;
      continue;
    }

    if (msg.role === 'character' && msg.isFinalized && latestUserMessageId !== null) {
      const groupKey = msg.turnGroupId || msg.id;
      countedTurnPairs.add(`${latestUserMessageId}\0${groupKey}`);
    }
  }

  return countedTurnPairs.size;
}

/**
 * 개별 미션의 경계 이후 문맥이 판정 전송 창(sentMessageIds)과 이전 검증 커서(verifiedCleanMessageId)로
 * 미검증 공백 없이 완전히 덮이는지 판별한다.
 *
 * - DOM에서 경계 자체가 유실되어 관찰 누락이 생긴 경우(hasCompleteContext === false)는 false.
 * - 경계 이후 메시지가 모두 전송 창에 포함되면 true.
 * - 슬라이딩 윈도우 상한으로 앞부분이 전송 창에서 잘렸더라도, 잘린 마지막 메시지까지
 *   이미 직전 판정에서 금지 조건 위반 없음(verifiedCleanMessageId)으로 검증되었다면 공백이 없으므로 true.
 */
export function hasCompleteMissionContextInWindow(params: {
  messages: ObservedMessage[];
  boundaryMessageId: string | null;
  boundaryIndex: number;
  targetIndex: number;
  sentMessageIds: ReadonlySet<string>;
  verifiedCleanMessageId?: string | null;
}): boolean {
  const {
    messages,
    boundaryMessageId,
    boundaryIndex,
    targetIndex,
    sentMessageIds,
    verifiedCleanMessageId,
  } = params;

  const { messages: postBoundary, hasCompleteContext } = getPostBoundaryMessages(
    messages.filter((msg) => msg.index <= targetIndex),
    boundaryMessageId,
    boundaryIndex,
    verifiedCleanMessageId,
  );
  if (!hasCompleteContext) {
    return false;
  }

  const upToTarget = postBoundary.filter((msg) => msg.index <= targetIndex);
  const target = upToTarget.at(-1);
  if (!target || target.index !== targetIndex || !sentMessageIds.has(target.id)) return false;
  const prior = upToTarget.slice(0, -1);
  const user = [...prior].reverse().find((msg) => msg.role !== 'narrator');
  if (user?.role !== 'user' || !sentMessageIds.has(user.id)) return false;
  const cursor = prior.findIndex((msg) => msg.id === verifiedCleanMessageId);
  const required = upToTarget.slice(cursor + 1);
  return required.length > 0 && required.every((msg) => sentMessageIds.has(msg.id));
}
