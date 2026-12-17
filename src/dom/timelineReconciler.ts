import type { ChatObservationSnapshot, MessageRole, ObservedMessage } from '../shared/types';

export interface DomMessageInput {
  id: string;
  index: number;
  role: MessageRole;
  speakerName?: string;
  avatarUrl?: string;
  text: string;
  isStreaming: boolean;
  variantLabel?: string;
}

export interface ReconcileInput {
  previous: ObservedMessage[];
  visible: DomMessageInput[];
  isNearBottom: boolean;
  scrollMoved: boolean;
  hasVirtualSpacer: boolean;
  hasBottomVirtualSpacer?: boolean;
  /** 스크롤 컨테이너가 하단 가상 패딩 없이 맨 바닥에 닿아 있는지 (꼬리 유령 메시지 판별용) */
  atBottomWithoutVirtualTail?: boolean;
  now: number;
}

export interface ReconcileOutput {
  messages: ObservedMessage[];
  mutationKind: ChatObservationSnapshot['mutationKind'];
  affectedMessageId?: string;
  /** 이번 스캔에서 실제 삭제로 확정된 메시지 ID 목록 */
  deletedIds: string[];
  isStreaming: boolean;
}

type MutationKind = ChatObservationSnapshot['mutationKind'];

const MUTATION_PRIORITY: Record<MutationKind, number> = {
  none: 0,
  append: 1,
  stream: 2,
  edit: 3,
  regenerate: 4,
  delete: 5,
};

/**
 * 메시지 본문 변경 여부를 빠르게 대조하기 위한 결정적 64비트 해시(FNV-1a 이중 레인).
 * 브라우저·노드 환경 모두에서 외부 의존성 없이 동일하게 동작한다.
 */
export function hashText(text: string): string {
  const normalized = text.replace(/\r\n/g, '\n');
  let h1 = 0x811c9dc5;
  let h2 = 0x9e3779b9;

  for (let i = 0; i < normalized.length; i += 1) {
    const code = normalized.charCodeAt(i);
    h1 ^= code;
    h1 = Math.imul(h1, 0x01000193) >>> 0;
    h2 ^= code + i;
    h2 = Math.imul(h2, 0x85ebca6b) >>> 0;
  }

  return `${h1.toString(16).padStart(8, '0')}-${h2.toString(16).padStart(8, '0')}-${normalized.length}`;
}

function findLastUserBefore<T extends { id: string; role: MessageRole }>(
  list: readonly T[],
  endExclusive: number,
): T | null {
  for (let i = endExclusive - 1; i >= 0; i -= 1) {
    const item = list[i];
    if (item && item.role === 'user') {
      return item;
    }
  }
  return null;
}

function isTemporaryClientId(id: string): boolean {
  return /^(?:pending-|local-)/i.test(id);
}

function dedupeAndSortVisible(visible: readonly DomMessageInput[]): DomMessageInput[] {
  const byId = new Map<string, DomMessageInput>();
  for (const item of visible) {
    byId.set(item.id, item);
  }
  return Array.from(byId.values()).sort((a, b) => a.index - b.index);
}

/**
 * 이전 타임라인과 현재 DOM에 보이는 메시지 목록을 병합해 논리적 타임라인을 유지한다.
 * 가상 스크롤로 화면 밖으로 언마운트된 메시지는 삭제하지 않고 isOffscreen=true로 보존하며,
 * 실제 삭제·수정·재생성·스트리밍 완료를 구분한다.
 */
export function reconcileTimeline(input: ReconcileInput): ReconcileOutput {
  const {
    previous,
    isNearBottom,
    scrollMoved,
    hasVirtualSpacer,
    hasBottomVirtualSpacer,
    atBottomWithoutVirtualTail,
    now,
  } = input;
  const hasBottomTail =
    hasBottomVirtualSpacer ?? (hasVirtualSpacer && atBottomWithoutVirtualTail === false);
  const sortedVisible = dedupeAndSortVisible(input.visible);

  if (sortedVisible.length === 0) {
    if (previous.length === 0) {
      return {
        messages: [],
        mutationKind: 'none',
        deletedIds: [],
        isStreaming: false,
      };
    }

    // 가상 스크롤 중이거나 스크롤 이동으로 일시적으로 빈 DOM이 관찰되면 기존 타임라인을 보존한다.
    if (hasVirtualSpacer || scrollMoved || !isNearBottom) {
      return {
        messages: previous.map((msg) => (msg.isOffscreen ? msg : { ...msg, isOffscreen: true })),
        mutationKind: 'none',
        deletedIds: [],
        isStreaming: false,
      };
    }

    return {
      messages: [],
      mutationKind: 'delete',
      affectedMessageId: previous[0]?.id,
      deletedIds: previous.map((msg) => msg.id),
      isStreaming: false,
    };
  }

  const minVisibleIndex = sortedVisible[0]!.index;
  const maxVisibleIndex = sortedVisible[sortedVisible.length - 1]!.index;

  const visibleById = new Map<string, DomMessageInput>();
  for (const vis of sortedVisible) {
    visibleById.set(vis.id, vis);
  }

  const previousById = new Map<string, ObservedMessage>();
  for (const prev of previous) {
    previousById.set(prev.id, prev);
  }

  // 마지막 캐릭터 답변이 새 ID로 교체된 재생성인지 삭제 분류 전에 먼저 판별한다.
  let replacedPrevTail: ObservedMessage | null = null;
  let replacingVisTail: DomMessageInput | null = null;

  const prevTail = previous[previous.length - 1];
  const visTail = sortedVisible[sortedVisible.length - 1];

  if (
    prevTail &&
    visTail &&
    prevTail.role === 'character' &&
    visTail.role === 'character' &&
    !visibleById.has(prevTail.id) &&
    !previousById.has(visTail.id)
  ) {
    const prevPrecedingUser = findLastUserBefore(previous, previous.length - 1);
    const visPrecedingUser = findLastUserBefore(sortedVisible, sortedVisible.length - 1);

    const samePrecedingUser =
      prevPrecedingUser !== null &&
      visPrecedingUser !== null &&
      prevPrecedingUser.id === visPrecedingUser.id;
    const sameInitialGreetingSlot =
      prevPrecedingUser === null &&
      visPrecedingUser === null &&
      prevTail.index === visTail.index &&
      isNearBottom &&
      !scrollMoved;

    if (samePrecedingUser || sameInitialGreetingSlot) {
      replacedPrevTail = prevTail;
      replacingVisTail = visTail;
    }
  }

  // 제타의 낙관적 임시 ID(pending-user-message, local-*)가 동일 본문의 서버 ID(message-...)로 교체된 경우
  // 실제 삭제가 아닌 서버 ID 동기화로 식별해 불필요한 delete/append 이벤트를 막는다.
  const syncedPrevByVisId = new Map<string, ObservedMessage>();
  const syncedPrevIds = new Set<string>();
  const unmatchedNewVisible = sortedVisible.filter(
    (vis) => !previousById.has(vis.id) && vis.id !== replacingVisTail?.id,
  );
  for (const prev of previous) {
    if (visibleById.has(prev.id) || prev.id === replacedPrevTail?.id) {
      continue;
    }
    if (!isTemporaryClientId(prev.id)) {
      continue;
    }
    const candidate = unmatchedNewVisible.find(
      (vis) =>
        !syncedPrevByVisId.has(vis.id) &&
        vis.role === prev.role &&
        Math.abs(vis.index - prev.index) <= 2 &&
        hashText(vis.text) === prev.contentHash,
    );
    if (candidate) {
      syncedPrevByVisId.set(candidate.id, prev);
      syncedPrevIds.add(prev.id);
    }
  }

  // 한 화면의 메시지는 날짜·배너로 index가 건너뛰어도 연결된다.
  // 좌표가 바뀌면 같은 화면이 반복 관찰돼도 공통 ID 없이 이전 구간을 연결하지 않는다.
  const firstMatchedPrevIdx = previous.findIndex((msg) => visibleById.has(msg.id));
  const lastMatchedPrevIdx = previous.findLastIndex((msg) => visibleById.has(msg.id));
  const requireIds = previous.some((msg) => {
    const visible = visibleById.get(msg.id);
    return msg.requiresOverlap || (visible && visible.index !== msg.index);
  });
  const touched = new Set<number>();
  for (const msg of previous) {
    const start = msg.observedStart;
    if (start === undefined) continue;
    if (visibleById.has(msg.id) || (!requireIds && start <= maxVisibleIndex + 1 && msg.index >= minVisibleIndex - 1)) {
      touched.add(start);
    }
  }

  const firstAnchor = previous[firstMatchedPrevIdx];
  const lastAnchor = previous[lastMatchedPrevIdx];
  const firstShift = firstAnchor ? visibleById.get(firstAnchor.id)!.index - firstAnchor.index : 0;
  const lastShift = lastAnchor ? visibleById.get(lastAnchor.id)!.index - lastAnchor.index : 0;

  // 새 화면이 이전 공백보다 넓어져도 분리된 구간 전체가 같은 방향으로 이동해야 한다.
  const isDetached = (msg: ObservedMessage) =>
    msg.observedStart !== undefined && !touched.has(msg.observedStart);
  const detached = previous.filter(isDetached);
  const before = detached.filter((msg) => msg.index < (firstAnchor?.index ?? minVisibleIndex)).at(-1);
  const after = detached.find((msg) => msg.index > (lastAnchor?.index ?? minVisibleIndex - 1));
  const beforeShift = before ? Math.min(firstShift, minVisibleIndex - 1 - before.index) : 0;
  const afterShift = after ? Math.max(lastShift, maxVisibleIndex + 1 - after.index) : 0;

  // 현재 DOM에 없는 이전 메시지를 가상 스크롤 언마운트(offscreen)와 실제 삭제로 분류한다.
  const keptOffscreen: ObservedMessage[] = [];
  const deletedIds: string[] = [];

  for (const [prevIdx, prev] of previous.entries()) {
    if (visibleById.has(prev.id) || prev.id === replacedPrevTail?.id || syncedPrevIds.has(prev.id)) {
      continue;
    }

    // 한 화면은 연속되므로 두 공통 ID 사이의 누락은 이전 구간이나 좌표와 무관하게 삭제다.
    if (prevIdx > firstMatchedPrevIdx && prevIdx < lastMatchedPrevIdx) {
      deletedIds.push(prev.id);
      continue;
    }

    // 공통 ID 바깥의 과거 좌표는 가장 가까운 공통 ID의 이동량으로 보정한다.
    // 다른 구간은 뷰포트와 숫자가 겹치더라도 삭제 근거가 없다.
    if (isDetached(prev)) {
      // 실제 바닥에서는 마지막 공통 ID 뒤에 남아 있을 가상 구간이 없다.
      if (atBottomWithoutVirtualTail && lastMatchedPrevIdx >= 0 && prevIdx > lastMatchedPrevIdx) {
        deletedIds.push(prev.id);
        continue;
      }
      const shift = before && prev.index <= before.index ? beforeShift : afterShift;
      keptOffscreen.push({ ...prev, index: prev.index + shift, isOffscreen: true });
      continue;
    }
    const shift = firstAnchor && prev.index < firstAnchor.index ? firstShift : lastShift;
    const projected = shift ? { ...prev, index: prev.index + shift } : prev;

    if (projected.index < minVisibleIndex) {
      // 뷰포트 위쪽으로 벗어난 메시지: 가상 스크롤이나 스크롤 이동 중이면 보존한다.
      if (hasVirtualSpacer || scrollMoved) {
        keptOffscreen.push(projected.isOffscreen ? projected : { ...projected, isOffscreen: true });
      } else {
        deletedIds.push(prev.id);
      }
      continue;
    }

    if (projected.index > maxVisibleIndex) {
      // 뷰포트 아래쪽 꼬리 메시지:
      // 1) 하단 가상 패딩이 없는 바닥 근처에서 스크롤 없이 사라졌거나,
      // 2) 하단 가상 패딩 없이 스크롤 맨 바닥에 도달했는데도 DOM에 없다면 실제 삭제다.
      if ((isNearBottom && !scrollMoved && !hasBottomTail) || atBottomWithoutVirtualTail) {
        deletedIds.push(prev.id);
      } else {
        keptOffscreen.push(projected.isOffscreen ? projected : { ...projected, isOffscreen: true });
      }
      continue;
    }

    // 현재 보이는 인덱스 범위 [minVisibleIndex..maxVisibleIndex] 안쪽에서 사라진 항목은 실제 삭제다.
    deletedIds.push(prev.id);
  }

  let maxTimelineIndex = maxVisibleIndex;
  for (const offscreen of keptOffscreen) {
    if (offscreen.index > maxTimelineIndex) {
      maxTimelineIndex = offscreen.index;
    }
  }

  let mutationKind: MutationKind = 'none';
  let affectedMessageId: string | undefined;

  const recordMutation = (candidate: MutationKind, messageId?: string) => {
    if (MUTATION_PRIORITY[candidate] > MUTATION_PRIORITY[mutationKind]) {
      mutationKind = candidate;
      affectedMessageId = messageId;
    } else if (
      candidate !== 'none' &&
      MUTATION_PRIORITY[candidate] === MUTATION_PRIORITY[mutationKind] &&
      !affectedMessageId
    ) {
      affectedMessageId = messageId;
    }
  };

  if (deletedIds.length > 0) {
    recordMutation('delete', deletedIds[0]);
  }

  const nextVisibleMessages: ObservedMessage[] = [];

  for (const vis of sortedVisible) {
    const contentHash = hashText(vis.text);
    const isTailCharacter = vis.role === 'character' && vis.index >= maxTimelineIndex;

    if (replacedPrevTail && replacingVisTail && vis.id === replacingVisTail.id) {
      // 직전 사용자 발화 뒤의 꼬리 캐릭터 답변이 새 ID로 교체된 경우: turnGroupId를 유지한다.
      // 본문과 변형 배지가 모두 동일하면 재생성이 아닌 서버 ID 동기화(local-reply -> message-...)로 본다.
      const isSameContentSync =
        replacedPrevTail.isFinalized &&
        !vis.isStreaming &&
        contentHash === replacedPrevTail.contentHash &&
        (!vis.variantLabel || vis.variantLabel === replacedPrevTail.variantLabel);
      const nextVersion =
        replacedPrevTail.isFinalized && !isSameContentSync
          ? replacedPrevTail.version + 1
          : replacedPrevTail.version;
      const isFinalized = !vis.isStreaming;

      nextVisibleMessages.push({
        id: vis.id,
        index: vis.index,
        role: vis.role,
        speakerName: vis.speakerName ?? replacedPrevTail.speakerName,
        avatarUrl: vis.avatarUrl ?? replacedPrevTail.avatarUrl,
        text: vis.text,
        contentHash,
        version: nextVersion,
        turnGroupId: replacedPrevTail.turnGroupId,
        isFinalized,
        isOffscreen: false,
        variantLabel: vis.variantLabel ?? replacedPrevTail.variantLabel,
        firstSeenAt: isSameContentSync ? replacedPrevTail.firstSeenAt : now,
        updatedAt: isSameContentSync ? replacedPrevTail.updatedAt : now,
      });

      if (vis.isStreaming) {
        recordMutation('stream', vis.id);
      } else if (replacedPrevTail.isFinalized && !isSameContentSync) {
        recordMutation('regenerate', vis.id);
      } else if (!isSameContentSync) {
        recordMutation('append', vis.id);
      }
      continue;
    }

    const syncedPrev = syncedPrevByVisId.get(vis.id);
    if (syncedPrev) {
      const isFinalized = !vis.isStreaming;
      nextVisibleMessages.push({
        ...syncedPrev,
        id: vis.id,
        index: vis.index,
        speakerName: vis.speakerName ?? syncedPrev.speakerName,
        avatarUrl: vis.avatarUrl ?? syncedPrev.avatarUrl,
        isFinalized,
        isOffscreen: false,
        variantLabel: vis.variantLabel ?? syncedPrev.variantLabel,
      });
      if (vis.isStreaming) {
        recordMutation('stream', vis.id);
      } else if (!syncedPrev.isFinalized) {
        recordMutation('append', vis.id);
      }
      continue;
    }

    const prev = previousById.get(vis.id);

    if (!prev) {
      const isFinalized = !vis.isStreaming;
      nextVisibleMessages.push({
        id: vis.id,
        index: vis.index,
        role: vis.role,
        speakerName: vis.speakerName,
        avatarUrl: vis.avatarUrl,
        text: vis.text,
        contentHash,
        version: 1,
        turnGroupId: vis.id,
        isFinalized,
        isOffscreen: false,
        variantLabel: vis.variantLabel,
        firstSeenAt: now,
        updatedAt: now,
      });

      recordMutation(vis.isStreaming ? 'stream' : 'append', vis.id);
      continue;
    }

    const contentChanged = contentHash !== prev.contentHash;
    const variantChanged = Boolean(vis.variantLabel && vis.variantLabel !== prev.variantLabel);

    if (vis.isStreaming) {
      // 스트리밍 중에는 edit/regenerate로 오판하지 않는다.
      // 이미 확정됐던 메시지가 다시 스트리밍을 시작한 경우에만 버전을 1회 올린다.
      const nextVersion = prev.isFinalized ? prev.version + 1 : prev.version;
      nextVisibleMessages.push({
        ...prev,
        index: vis.index,
        role: vis.role,
        speakerName: vis.speakerName ?? prev.speakerName,
        avatarUrl: vis.avatarUrl ?? prev.avatarUrl,
        text: vis.text,
        contentHash,
        version: nextVersion,
        isFinalized: false,
        isOffscreen: false,
        variantLabel: vis.variantLabel ?? prev.variantLabel,
        updatedAt: contentChanged || prev.isFinalized ? now : prev.updatedAt,
      });

      recordMutation('stream', vis.id);
      continue;
    }

    if (!prev.isFinalized) {
      // 스트리밍에서 확정으로 전환되는 순간: 최초 답변이면 append, 재생성/재스트리밍이면 regenerate/edit.
      nextVisibleMessages.push({
        ...prev,
        index: vis.index,
        role: vis.role,
        speakerName: vis.speakerName ?? prev.speakerName,
        avatarUrl: vis.avatarUrl ?? prev.avatarUrl,
        text: vis.text,
        contentHash,
        isFinalized: true,
        isOffscreen: false,
        variantLabel: vis.variantLabel ?? prev.variantLabel,
        updatedAt: now,
      });

      if (prev.version > 1) {
        recordMutation(isTailCharacter ? 'regenerate' : 'edit', vis.id);
      } else {
        recordMutation('append', vis.id);
      }
      continue;
    }

    if (contentChanged) {
      const nextVersion = prev.version + 1;
      nextVisibleMessages.push({
        ...prev,
        index: vis.index,
        role: vis.role,
        speakerName: vis.speakerName ?? prev.speakerName,
        avatarUrl: vis.avatarUrl ?? prev.avatarUrl,
        text: vis.text,
        contentHash,
        version: nextVersion,
        isFinalized: true,
        isOffscreen: false,
        variantLabel: vis.variantLabel ?? prev.variantLabel,
        updatedAt: now,
      });

      if (isTailCharacter && variantChanged) {
        recordMutation('regenerate', vis.id);
      } else {
        recordMutation('edit', vis.id);
      }
      continue;
    }

    // 본문이 동일한 중복 관찰(또는 오프스크린 복귀): 버전과 수정 시각을 그대로 유지한다.
    nextVisibleMessages.push({
      ...prev,
      index: vis.index,
      speakerName: vis.speakerName ?? prev.speakerName,
      avatarUrl: vis.avatarUrl ?? prev.avatarUrl,
      isOffscreen: false,
      variantLabel: vis.variantLabel ?? prev.variantLabel,
    });
  }

  const mergedMessages = [...keptOffscreen, ...nextVisibleMessages].sort((a, b) => {
    if (a.index !== b.index) {
      return a.index - b.index;
    }
    return a.firstSeenAt - b.firstSeenAt;
  });

  let mergedStart = minVisibleIndex;
  for (const msg of keptOffscreen) {
    if (msg.observedStart !== undefined && touched.has(msg.observedStart)) {
      mergedStart = Math.min(mergedStart, msg.index);
    }
  }
  const requiresOverlap = requireIds && keptOffscreen.some(
    (msg) => !touched.has(msg.observedStart ?? msg.index),
  );
  // 구간의 이전 시작 좌표가 다른 구간과 중복되지 않도록 보정된 첫 위치를 사용한다.
  const offscreenStarts = new Map<number, number>();
  const observed = mergedMessages.map((msg) => {
    const start = msg.observedStart ?? msg.index;
    let observedStart = mergedStart;
    if (msg.isOffscreen && !touched.has(start)) {
      observedStart = offscreenStarts.get(start) ?? msg.index;
      offscreenStarts.set(start, observedStart);
    }
    return { ...msg, observedStart, requiresOverlap };
  });

  const isStreaming = sortedVisible.some((vis) => vis.isStreaming);

  return {
    messages: observed,
    mutationKind,
    affectedMessageId: mutationKind === 'none' ? undefined : affectedMessageId,
    deletedIds,
    isStreaming,
  };
}
