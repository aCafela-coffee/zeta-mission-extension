import { afterEach, describe, expect, it, vi } from 'vitest';
import { ZETA_SELECTORS } from '../../src/dom/selectors';
import {
  hashText,
  reconcileTimeline,
  type DomMessageInput,
} from '../../src/dom/timelineReconciler';
import {
  createZetaDomObserver,
  detectThemeMode,
  extractHostRoomContext,
  parseZetaRoomId,
} from '../../src/dom/zetaAdapter';
import type { ChatObservationSnapshot, ObservedMessage } from '../../src/shared/types';

function makeDomMsg(
  overrides: Partial<DomMessageInput> & Pick<DomMessageInput, 'id' | 'index' | 'role' | 'text'>,
): DomMessageInput {
  return {
    isStreaming: false,
    ...overrides,
  };
}

describe('hashText', () => {
  it('returns deterministic hashes and normalizes CRLF line endings', () => {
    expect(hashText('안녕\n반가워')).toBe(hashText('안녕\r\n반가워'));
    expect(hashText('안녕')).not.toBe(hashText('안녕하세요'));
  });
});

describe('reconcileTimeline', () => {
  it('appends new messages and ignores identical duplicate observations', () => {
    const first = reconcileTimeline({
      previous: [],
      visible: [
        makeDomMsg({ id: 'u1', index: 0, role: 'user', text: '주말에 뭐 해?' }),
        makeDomMsg({
          id: 'c1',
          index: 1,
          role: 'character',
          speakerName: '서하',
          text: '아직 별 계획 없어.',
        }),
      ],
      isNearBottom: true,
      scrollMoved: false,
      hasVirtualSpacer: false,
      now: 1000,
    });

    expect(first.mutationKind).toBe('append');
    expect(first.isStreaming).toBe(false);
    expect(first.messages).toHaveLength(2);
    expect(first.messages[1]?.version).toBe(1);
    expect(first.messages[1]?.isFinalized).toBe(true);
    expect(first.messages[1]?.turnGroupId).toBe('c1');

    const duplicate = reconcileTimeline({
      previous: first.messages,
      visible: [
        makeDomMsg({ id: 'u1', index: 0, role: 'user', text: '주말에 뭐 해?' }),
        makeDomMsg({
          id: 'c1',
          index: 1,
          role: 'character',
          speakerName: '서하',
          text: '아직 별 계획 없어.',
        }),
      ],
      isNearBottom: true,
      scrollMoved: false,
      hasVirtualSpacer: false,
      now: 2000,
    });

    expect(duplicate.mutationKind).toBe('none');
    expect(duplicate.affectedMessageId).toBeUndefined();
    expect(duplicate.messages[1]?.version).toBe(1);
    expect(duplicate.messages[1]?.firstSeenAt).toBe(1000);
    expect(duplicate.messages[1]?.updatedAt).toBe(1000);
  });

  it('transitions streaming -> finalized without falsely triggering edit or regenerate', () => {
    const base = reconcileTimeline({
      previous: [],
      visible: [makeDomMsg({ id: 'u1', index: 0, role: 'user', text: '안녕' })],
      isNearBottom: true,
      scrollMoved: false,
      hasVirtualSpacer: false,
      now: 1000,
    });

    const chunk1 = reconcileTimeline({
      previous: base.messages,
      visible: [
        makeDomMsg({ id: 'u1', index: 0, role: 'user', text: '안녕' }),
        makeDomMsg({ id: 'c1', index: 1, role: 'character', text: '안', isStreaming: true }),
      ],
      isNearBottom: true,
      scrollMoved: false,
      hasVirtualSpacer: false,
      now: 1200,
    });

    expect(chunk1.mutationKind).toBe('stream');
    expect(chunk1.isStreaming).toBe(true);
    expect(chunk1.messages[1]?.isFinalized).toBe(false);
    expect(chunk1.messages[1]?.version).toBe(1);

    const chunk2 = reconcileTimeline({
      previous: chunk1.messages,
      visible: [
        makeDomMsg({ id: 'u1', index: 0, role: 'user', text: '안녕' }),
        makeDomMsg({ id: 'c1', index: 1, role: 'character', text: '안녕, 오늘', isStreaming: true }),
      ],
      isNearBottom: true,
      scrollMoved: false,
      hasVirtualSpacer: false,
      now: 1500,
    });

    expect(chunk2.mutationKind).toBe('stream');
    expect(chunk2.isStreaming).toBe(true);
    expect(chunk2.messages[1]?.isFinalized).toBe(false);
    expect(chunk2.messages[1]?.version).toBe(1);

    const finalized = reconcileTimeline({
      previous: chunk2.messages,
      visible: [
        makeDomMsg({ id: 'u1', index: 0, role: 'user', text: '안녕' }),
        makeDomMsg({
          id: 'c1',
          index: 1,
          role: 'character',
          text: '안녕, 오늘 기분 좋아 보인다.',
          isStreaming: false,
        }),
      ],
      isNearBottom: true,
      scrollMoved: false,
      hasVirtualSpacer: false,
      now: 2500,
    });

    expect(finalized.mutationKind).toBe('append');
    expect(finalized.isStreaming).toBe(false);
    expect(finalized.messages[1]?.isFinalized).toBe(true);
    expect(finalized.messages[1]?.version).toBe(1);

    const repeat = reconcileTimeline({
      previous: finalized.messages,
      visible: [
        makeDomMsg({ id: 'u1', index: 0, role: 'user', text: '안녕' }),
        makeDomMsg({
          id: 'c1',
          index: 1,
          role: 'character',
          text: '안녕, 오늘 기분 좋아 보인다.',
          isStreaming: false,
        }),
      ],
      isNearBottom: true,
      scrollMoved: false,
      hasVirtualSpacer: false,
      now: 3000,
    });

    expect(repeat.mutationKind).toBe('none');
  });

  it('keeps virtual-scroll unmounted items above and below viewport as isOffscreen=true', () => {
    const initial = reconcileTimeline({
      previous: [],
      visible: [
        makeDomMsg({ id: 'm0', index: 0, role: 'user', text: '첫 말' }),
        makeDomMsg({ id: 'm1', index: 1, role: 'character', text: '첫 답' }),
        makeDomMsg({ id: 'm2', index: 2, role: 'user', text: '둘째 말' }),
        makeDomMsg({ id: 'm3', index: 3, role: 'character', text: '둘째 답' }),
      ],
      isNearBottom: true,
      scrollMoved: false,
      hasVirtualSpacer: true,
      now: 1000,
    });

    // 새 메시지 도착으로 상단 m0, m1이 가상 스크롤 바깥으로 밀려남
    const topUnmounted = reconcileTimeline({
      previous: initial.messages,
      visible: [
        makeDomMsg({ id: 'm2', index: 2, role: 'user', text: '둘째 말' }),
        makeDomMsg({ id: 'm3', index: 3, role: 'character', text: '둘째 답' }),
        makeDomMsg({ id: 'm4', index: 4, role: 'user', text: '셋째 말' }),
      ],
      isNearBottom: true,
      scrollMoved: false,
      hasVirtualSpacer: true,
      now: 2000,
    });

    expect(topUnmounted.mutationKind).toBe('append');
    expect(topUnmounted.messages).toHaveLength(5);
    expect(topUnmounted.messages.find((m) => m.id === 'm0')?.isOffscreen).toBe(true);
    expect(topUnmounted.messages.find((m) => m.id === 'm1')?.isOffscreen).toBe(true);
    expect(topUnmounted.messages.find((m) => m.id === 'm2')?.isOffscreen).toBe(false);

    // 사용자가 위로 스크롤해 하단 m3, m4가 언마운트되고 m0, m1이 복귀함
    const scrolledUp = reconcileTimeline({
      previous: topUnmounted.messages,
      visible: [
        makeDomMsg({ id: 'm0', index: 0, role: 'user', text: '첫 말' }),
        makeDomMsg({ id: 'm1', index: 1, role: 'character', text: '첫 답' }),
        makeDomMsg({ id: 'm2', index: 2, role: 'user', text: '둘째 말' }),
      ],
      isNearBottom: false,
      scrollMoved: true,
      hasVirtualSpacer: true,
      now: 3000,
    });

    expect(scrolledUp.mutationKind).toBe('none');
    expect(scrolledUp.messages).toHaveLength(5);
    expect(scrolledUp.messages.find((m) => m.id === 'm0')?.isOffscreen).toBe(false);
    expect(scrolledUp.messages.find((m) => m.id === 'm3')?.isOffscreen).toBe(true);
    expect(scrolledUp.messages.find((m) => m.id === 'm4')?.isOffscreen).toBe(true);
  });

  it('detects REAL deletion inside visible index range (with or without re-indexing)', () => {
    const initial = reconcileTimeline({
      previous: [],
      visible: [
        makeDomMsg({ id: 'm0', index: 0, role: 'user', text: 'A' }),
        makeDomMsg({ id: 'm1', index: 1, role: 'character', text: 'B' }),
        makeDomMsg({ id: 'm2', index: 2, role: 'user', text: 'C' }),
      ],
      isNearBottom: true,
      scrollMoved: false,
      hasVirtualSpacer: true,
      now: 1000,
    });

    // 인덱스 간격이 남은 삭제 (0, 2만 존재)
    const gapDelete = reconcileTimeline({
      previous: initial.messages,
      visible: [
        makeDomMsg({ id: 'm0', index: 0, role: 'user', text: 'A' }),
        makeDomMsg({ id: 'm2', index: 2, role: 'user', text: 'C' }),
      ],
      isNearBottom: true,
      scrollMoved: false,
      hasVirtualSpacer: true,
      now: 2000,
    });

    expect(gapDelete.mutationKind).toBe('delete');
    expect(gapDelete.affectedMessageId).toBe('m1');
    expect(gapDelete.messages.map((m) => m.id)).toEqual(['m0', 'm2']);

    // 가상 스크롤러가 m2를 index 1로 재색인한 삭제
    const reindexedDelete = reconcileTimeline({
      previous: initial.messages,
      visible: [
        makeDomMsg({ id: 'm0', index: 0, role: 'user', text: 'A' }),
        makeDomMsg({ id: 'm2', index: 1, role: 'user', text: 'C' }),
      ],
      isNearBottom: true,
      scrollMoved: false,
      hasVirtualSpacer: true,
      now: 2000,
    });

    expect(reindexedDelete.mutationKind).toBe('delete');
    expect(reindexedDelete.affectedMessageId).toBe('m1');
    expect(reindexedDelete.messages.map((m) => m.id)).toEqual(['m0', 'm2']);
  });

  it('detects REAL tail deletion when isNearBottom && !scrollMoved', () => {
    const initial = reconcileTimeline({
      previous: [],
      visible: [
        makeDomMsg({ id: 'm0', index: 0, role: 'user', text: '안녕' }),
        makeDomMsg({ id: 'm1', index: 1, role: 'character', text: '반가워' }),
      ],
      isNearBottom: true,
      scrollMoved: false,
      hasVirtualSpacer: true,
      now: 1000,
    });

    const tailDeleted = reconcileTimeline({
      previous: initial.messages,
      visible: [makeDomMsg({ id: 'm0', index: 0, role: 'user', text: '안녕' })],
      isNearBottom: true,
      scrollMoved: false,
      hasVirtualSpacer: true,
      now: 2000,
    });

    expect(tailDeleted.mutationKind).toBe('delete');
    expect(tailDeleted.affectedMessageId).toBe('m1');
    expect(tailDeleted.deletedIds).toEqual(['m1']);
    expect(tailDeleted.messages.map((m) => m.id)).toEqual(['m0']);

    // 바닥에 완전히 도달했고 하단 가상 패딩이 없다면(atBottomWithoutVirtualTail: true),
    // 스크롤 이동 직후(scrollMoved: true)라도 남아 있던 유령 꼬리 메시지를 삭제 처리한다.
    const ghostCleaned = reconcileTimeline({
      previous: initial.messages,
      visible: [makeDomMsg({ id: 'm0', index: 0, role: 'user', text: '안녕' })],
      isNearBottom: true,
      scrollMoved: true,
      hasVirtualSpacer: true,
      atBottomWithoutVirtualTail: true,
      now: 2500,
    });
    expect(ghostCleaned.mutationKind).toBe('delete');
    expect(ghostCleaned.deletedIds).toEqual(['m1']);
    expect(ghostCleaned.messages.map((m) => m.id)).toEqual(['m0']);
  });

  it('M2: detects oldest head deletion and full clear (visible: []) when hasVirtualSpacer is false', () => {
    const initial = reconcileTimeline({
      previous: [],
      visible: [
        makeDomMsg({ id: 'm0', index: 0, role: 'user', text: '첫 말' }),
        makeDomMsg({ id: 'm1', index: 1, role: 'character', text: '첫 답' }),
      ],
      isNearBottom: true,
      scrollMoved: false,
      hasVirtualSpacer: false,
      now: 1000,
    });

    const headDeleted = reconcileTimeline({
      previous: initial.messages,
      visible: [makeDomMsg({ id: 'm1', index: 1, role: 'character', text: '첫 답' })],
      isNearBottom: true,
      scrollMoved: false,
      hasVirtualSpacer: false,
      now: 2000,
    });

    expect(headDeleted.mutationKind).toBe('delete');
    expect(headDeleted.affectedMessageId).toBe('m0');
    expect(headDeleted.messages.map((m) => m.id)).toEqual(['m1']);

    const clearedAll = reconcileTimeline({
      previous: headDeleted.messages,
      visible: [],
      isNearBottom: true,
      scrollMoved: false,
      hasVirtualSpacer: false,
      now: 3000,
    });

    expect(clearedAll.mutationKind).toBe('delete');
    expect(clearedAll.affectedMessageId).toBe('m1');
    expect(clearedAll.messages).toHaveLength(0);
  });

  it('detects finalized message edit and increments version', () => {
    const initial = reconcileTimeline({
      previous: [],
      visible: [
        makeDomMsg({ id: 'u1', index: 0, role: 'user', text: '토요일에 시간 있어?' }),
        makeDomMsg({ id: 'c1', index: 1, role: 'character', text: '응, 비어 있어.' }),
      ],
      isNearBottom: true,
      scrollMoved: false,
      hasVirtualSpacer: false,
      now: 1000,
    });

    const edited = reconcileTimeline({
      previous: initial.messages,
      visible: [
        makeDomMsg({ id: 'u1', index: 0, role: 'user', text: '주말에 일정이 비었네.' }),
        makeDomMsg({ id: 'c1', index: 1, role: 'character', text: '응, 비어 있어.' }),
      ],
      isNearBottom: true,
      scrollMoved: false,
      hasVirtualSpacer: false,
      now: 2000,
    });

    expect(edited.mutationKind).toBe('edit');
    expect(edited.affectedMessageId).toBe('u1');
    expect(edited.messages[0]?.version).toBe(2);
    expect(edited.messages[1]?.version).toBe(1);
  });

  it('detects in-place tail character regeneration via variantLabel change', () => {
    const initial = reconcileTimeline({
      previous: [],
      visible: [
        makeDomMsg({ id: 'u1', index: 0, role: 'user', text: '주말에 한가해.' }),
        makeDomMsg({
          id: 'c1',
          index: 1,
          role: 'character',
          text: '그렇구나, 푹 쉬어.',
          variantLabel: '1/1',
        }),
      ],
      isNearBottom: true,
      scrollMoved: false,
      hasVirtualSpacer: false,
      now: 1000,
    });

    const regenerated = reconcileTimeline({
      previous: initial.messages,
      visible: [
        makeDomMsg({ id: 'u1', index: 0, role: 'user', text: '주말에 한가해.' }),
        makeDomMsg({
          id: 'c1',
          index: 1,
          role: 'character',
          text: '그럼 토요일에 우리 둘이 만날래?',
          variantLabel: '2/2',
        }),
      ],
      isNearBottom: true,
      scrollMoved: false,
      hasVirtualSpacer: false,
      now: 2000,
    });

    expect(regenerated.mutationKind).toBe('regenerate');
    expect(regenerated.affectedMessageId).toBe('c1');
    expect(regenerated.messages[1]?.turnGroupId).toBe(initial.messages[1]?.turnGroupId);
    expect(regenerated.messages[1]?.version).toBe(2);
    expect(regenerated.messages[1]?.variantLabel).toBe('2/2');
  });

  it('detects tail character regeneration with a NEW message ID after the same user message', () => {
    const initial = reconcileTimeline({
      previous: [],
      visible: [
        makeDomMsg({ id: 'u1', index: 0, role: 'user', text: '주말에 일정이 비었어.' }),
        makeDomMsg({ id: 'c1', index: 1, role: 'character', text: '집에서 쉬어야겠네.' }),
      ],
      isNearBottom: true,
      scrollMoved: false,
      hasVirtualSpacer: false,
      now: 1000,
    });

    const originalTurnGroupId = initial.messages[1]!.turnGroupId;

    const regenerated = reconcileTimeline({
      previous: initial.messages,
      visible: [
        makeDomMsg({ id: 'u1', index: 0, role: 'user', text: '주말에 일정이 비었어.' }),
        makeDomMsg({
          id: 'c1-regen-2',
          index: 1,
          role: 'character',
          text: '시간 되면 이번 주말에 단둘이 볼래?',
        }),
      ],
      isNearBottom: true,
      scrollMoved: false,
      hasVirtualSpacer: false,
      now: 2000,
    });

    expect(regenerated.mutationKind).toBe('regenerate');
    expect(regenerated.affectedMessageId).toBe('c1-regen-2');
    expect(regenerated.messages).toHaveLength(2);
    expect(regenerated.messages[1]?.id).toBe('c1-regen-2');
    expect(regenerated.messages[1]?.turnGroupId).toBe(originalTurnGroupId);
    expect(regenerated.messages[1]?.version).toBe(2);
  });

  it('handles streaming regeneration without premature regenerate event or double version bump', () => {
    const initial = reconcileTimeline({
      previous: [],
      visible: [
        makeDomMsg({ id: 'u1', index: 0, role: 'user', text: '농담 하나 해줘.' }),
        makeDomMsg({ id: 'c1', index: 1, role: 'character', text: '글쎄...' }),
      ],
      isNearBottom: true,
      scrollMoved: false,
      hasVirtualSpacer: false,
      now: 1000,
    });

    const regenStreaming = reconcileTimeline({
      previous: initial.messages,
      visible: [
        makeDomMsg({ id: 'u1', index: 0, role: 'user', text: '농담 하나 해줘.' }),
        makeDomMsg({
          id: 'c1-v2',
          index: 1,
          role: 'character',
          text: '하하,',
          isStreaming: true,
        }),
      ],
      isNearBottom: true,
      scrollMoved: false,
      hasVirtualSpacer: false,
      now: 2000,
    });

    expect(regenStreaming.mutationKind).toBe('stream');
    expect(regenStreaming.isStreaming).toBe(true);
    expect(regenStreaming.messages[1]?.isFinalized).toBe(false);
    expect(regenStreaming.messages[1]?.turnGroupId).toBe('c1');
    expect(regenStreaming.messages[1]?.version).toBe(2);

    const regenFinalized = reconcileTimeline({
      previous: regenStreaming.messages,
      visible: [
        makeDomMsg({ id: 'u1', index: 0, role: 'user', text: '농담 하나 해줘.' }),
        makeDomMsg({
          id: 'c1-v2',
          index: 1,
          role: 'character',
          text: '하하, 그건 좀 웃기네!',
          isStreaming: false,
        }),
      ],
      isNearBottom: true,
      scrollMoved: false,
      hasVirtualSpacer: false,
      now: 3000,
    });

    expect(regenFinalized.mutationKind).toBe('regenerate');
    expect(regenFinalized.isStreaming).toBe(false);
    expect(regenFinalized.messages[1]?.isFinalized).toBe(true);
    expect(regenFinalized.messages[1]?.turnGroupId).toBe('c1');
    expect(regenFinalized.messages[1]?.version).toBe(2);
  });

  it('does not confuse a reply after a NEW user message with regeneration', () => {
    const turn1 = reconcileTimeline({
      previous: [],
      visible: [
        makeDomMsg({ id: 'u1', index: 0, role: 'user', text: '첫 질문' }),
        makeDomMsg({ id: 'c1', index: 1, role: 'character', text: '첫 답변' }),
      ],
      isNearBottom: true,
      scrollMoved: false,
      hasVirtualSpacer: true,
      now: 1000,
    });

    // u1, c1은 오프스크린으로 내려가고 u2, c2가 새로 추가됨
    const turn2 = reconcileTimeline({
      previous: turn1.messages,
      visible: [
        makeDomMsg({ id: 'u2', index: 2, role: 'user', text: '둘째 질문' }),
        makeDomMsg({ id: 'c2', index: 3, role: 'character', text: '둘째 답변' }),
      ],
      isNearBottom: true,
      scrollMoved: false,
      hasVirtualSpacer: true,
      now: 2000,
    });

    expect(turn2.mutationKind).toBe('append');
    expect(turn2.messages).toHaveLength(4);
    expect(turn2.messages.find((m) => m.id === 'c2')?.turnGroupId).toBe('c2');
    expect(turn2.messages.find((m) => m.id === 'c2')?.version).toBe(1);
    expect(turn2.messages.find((m) => m.id === 'c1')?.isOffscreen).toBe(true);
  });

  it('does not trigger regenerate or version bump when an unfinalized streaming message swaps ID', () => {
    const streaming = reconcileTimeline({
      previous: [],
      visible: [
        makeDomMsg({ id: 'u1', index: 0, role: 'user', text: '안녕' }),
        makeDomMsg({ id: 'temp-1', index: 1, role: 'character', text: '반가', isStreaming: true }),
      ],
      isNearBottom: true,
      scrollMoved: false,
      hasVirtualSpacer: false,
      now: 1000,
    });

    const swapped = reconcileTimeline({
      previous: streaming.messages,
      visible: [
        makeDomMsg({ id: 'u1', index: 0, role: 'user', text: '안녕' }),
        makeDomMsg({
          id: 'server-1',
          index: 1,
          role: 'character',
          text: '반가워!',
          isStreaming: false,
        }),
      ],
      isNearBottom: true,
      scrollMoved: false,
      hasVirtualSpacer: false,
      now: 2000,
    });

    expect(swapped.mutationKind).toBe('append');
    expect(swapped.messages[1]?.id).toBe('server-1');
    expect(swapped.messages[1]?.turnGroupId).toBe('temp-1');
    expect(swapped.messages[1]?.version).toBe(1);
    expect(swapped.messages[1]?.isFinalized).toBe(true);
  });
});

describe('parseZetaRoomId', () => {
  it('extracts room IDs from live Zeta, chats, localhost synthetic, and relative URLs', () => {
    expect(
      parseZetaRoomId('https://zeta-ai.io/ko/rooms/123e4567-e89b-12d3-a456-426614174000'),
    ).toBe('123e4567-e89b-12d3-a456-426614174000');
    expect(parseZetaRoomId('https://zeta-ai.io/en/rooms/room-abc?foo=bar#hash')).toBe('room-abc');
    expect(parseZetaRoomId('https://zeta-ai.io/rooms/direct-room')).toBe('direct-room');
    expect(parseZetaRoomId('https://zeta-ai.io/ko/chats/chat-42')).toBe('chat-42');
    expect(parseZetaRoomId('https://zeta-ai.io/chats/chat-99/')).toBe('chat-99');
    expect(parseZetaRoomId('http://localhost:4173/ko/rooms/synth-room-1')).toBe('synth-room-1');
    expect(parseZetaRoomId('/ko/rooms/relative-room')).toBe('relative-room');
  });

  it('returns null for non-room URLs', () => {
    expect(parseZetaRoomId('https://zeta-ai.io/ko')).toBeNull();
    expect(parseZetaRoomId('https://zeta-ai.io/ko/explore')).toBeNull();
    expect(parseZetaRoomId('https://zeta-ai.io/ko/rooms/')).toBeNull();
    expect(parseZetaRoomId('https://frame.pingpong.ai/v2/index.html')).toBeNull();
    expect(parseZetaRoomId('')).toBeNull();
  });
});

describe('detectThemeMode & extractHostRoomContext', () => {
  it('detects dark/light theme via attributes, classes, and computed luminance', () => {
    const darkDoc = {
      documentElement: { getAttribute: () => null, classList: { contains: () => false } },
      body: { getAttribute: () => null, classList: { contains: () => false } },
      defaultView: {
        getComputedStyle: () => ({ backgroundColor: 'rgb(21, 21, 22)' }),
      },
    } as unknown as Document;
    expect(detectThemeMode(darkDoc)).toBe('dark');

    const lightBgDoc = {
      documentElement: { getAttribute: () => null, classList: { contains: () => false } },
      body: { getAttribute: () => null, classList: { contains: () => false } },
      defaultView: {
        getComputedStyle: () => ({ backgroundColor: 'rgb(248, 249, 250)' }),
      },
    } as unknown as Document;
    expect(detectThemeMode(lightBgDoc)).toBe('light');

    const explicitLightDoc = {
      documentElement: {
        getAttribute: (name: string) => (name === 'data-theme' ? 'light' : null),
        classList: { contains: () => false },
      },
      body: { getAttribute: () => null, classList: { contains: () => false } },
    } as unknown as Document;
    expect(detectThemeMode(explicitLightDoc)).toBe('light');
  });

  it('extracts host room context from Zeta header selectors', () => {
    const titleSpan = { textContent: '도윤' };
    const avatarImg = {
      currentSrc: 'https://cdn.zeta-ai.io/profile-image/doyun.png',
      getAttribute: () => 'https://cdn.zeta-ai.io/profile-image/doyun.png',
    };
    const profileBtn = {
      textContent: '도윤',
      querySelector: (sel: string) => {
        if (sel.includes('title16')) return titleSpan;
        if (sel === 'img') return avatarImg;
        return null;
      },
    };
    const headerEl = {
      querySelector: () => null,
      getBoundingClientRect: () => ({ bottom: 64 }),
    };
    const iframeEl = {
      getBoundingClientRect: () => ({ left: 320, width: 640 }),
    };
    const introEl = {
      nodeType: 1,
      tagName: 'DIV',
      childNodes: [{ nodeType: 3, nodeValue: '차가운 선배와의 카페 대화' }],
      matches: () => false,
    };

    const mockDoc = {
      title: '도윤 - zeta',
      location: { href: 'https://zeta-ai.io/ko/rooms/room-uuid-1' },
      documentElement: { getAttribute: () => null, classList: { contains: () => false } },
      body: { getAttribute: () => null, classList: { contains: () => false } },
      defaultView: {
        getComputedStyle: () => ({ backgroundColor: 'rgb(21, 21, 22)' }),
      },
      querySelector: (sel: string) => {
        if (sel.includes('chat-header-profile')) return profileBtn;
        if (sel.includes('scene-header')) return headerEl;
        if (sel.includes('frame.pingpong.ai')) return iframeEl;
        if (sel.includes('intro-carousel')) return introEl;
        return null;
      },
    } as unknown as Document;

    const ctx = extractHostRoomContext(mockDoc);
    expect(ctx).toEqual({
      roomId: 'room-uuid-1',
      characterName: '도윤',
      characterAvatarUrl: 'https://cdn.zeta-ai.io/profile-image/doyun.png',
      characterProfile: '차가운 선배와의 카페 대화',
      theme: 'dark',
      headerBottomPx: 64,
      chatColumnRect: { left: 320, width: 640 },
    });

    expect(extractHostRoomContext(mockDoc, 'https://zeta-ai.io/ko/explore')).toBeNull();
  });

  it('H4: prefers scene-header bounds for wide-screen chatColumnRect and ad-pushed headerBottomPx', () => {
    // 상단 광고 배너로 scene-header가 top=54, bottom=106으로 내려오고, 넓은 화면(1280px)에서 768px 중앙 컬럼을 차지하는 실제 제타 구조
    const sceneHeaderEl = {
      querySelector: () => ({ textContent: '하윤' }),
      getBoundingClientRect: () => ({ top: 54, bottom: 106, height: 52, left: 256, width: 768 }),
    };
    const wideIframeEl = {
      getBoundingClientRect: () => ({ top: 106, bottom: 800, height: 694, left: 0, width: 1280 }),
    };

    const wideDoc = {
      title: '하윤 - zeta',
      location: { href: 'https://zeta-ai.io/ko/rooms/wide-room-1' },
      documentElement: { getAttribute: () => null, classList: { contains: () => false } },
      body: { getAttribute: () => null, classList: { contains: () => false } },
      defaultView: {
        getComputedStyle: () => ({ backgroundColor: 'rgb(21, 21, 22)' }),
      },
      querySelector: (sel: string) => {
        if (sel === ZETA_SELECTORS.HOST_SCENE_HEADER || sel.includes('scene-header')) {
          return sceneHeaderEl;
        }
        if (sel.includes('frame.pingpong.ai')) {
          return wideIframeEl;
        }
        return null;
      },
    } as unknown as Document;

    const wideCtx = extractHostRoomContext(wideDoc);
    expect(wideCtx?.headerBottomPx).toBe(106);
    expect(wideCtx?.chatColumnRect).toEqual({ left: 256, width: 768 });

    // scene-header 높이가 0이면 headerBottomPx는 기본값 56으로 폴백하고, 넓은 iframe은 <= 768px 중앙 정렬로 클램프된다.
    const collapsedHeaderEl = {
      querySelector: () => null,
      getBoundingClientRect: () => ({ top: 54, bottom: 54, height: 0, left: 0, width: 1280 }),
    };
    const fallbackDoc = {
      title: '하윤 - zeta',
      location: { href: 'https://zeta-ai.io/ko/rooms/wide-room-2' },
      documentElement: { getAttribute: () => null, classList: { contains: () => false } },
      body: { getAttribute: () => null, classList: { contains: () => false } },
      defaultView: {
        getComputedStyle: () => ({ backgroundColor: 'rgb(21, 21, 22)' }),
      },
      querySelector: (sel: string) => {
        if (sel === ZETA_SELECTORS.HOST_SCENE_HEADER || sel.includes('scene-header')) {
          return collapsedHeaderEl;
        }
        if (sel.includes('frame.pingpong.ai')) {
          return wideIframeEl;
        }
        return null;
      },
    } as unknown as Document;

    const fallbackCtx = extractHostRoomContext(fallbackDoc);
    expect(fallbackCtx?.headerBottomPx).toBe(56);
    expect(fallbackCtx?.chatColumnRect).toEqual({ left: 256, width: 768 });
  });
});

describe('createZetaDomObserver quiescence & lifecycle', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('finalizes streaming messages only after streaming UI stops AND quiescenceMs passes without text changes', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-01-01T00:00:00.000Z'));

    const observerHooks: { trigger: (() => void) | null } = { trigger: null };
    let disconnectCount = 0;

    class FakeMutationObserver {
      private cb: () => void;
      constructor(cb: () => void) {
        this.cb = cb;
      }
      observe() {
        observerHooks.trigger = this.cb;
      }
      disconnect() {
        disconnectCount += 1;
        observerHooks.trigger = null;
      }
    }

    let currentText = '잠깐';
    let isStopVisible = true;
    let isAttrStreaming = true;

    const createMockMessageEl = () => ({
      nodeType: 1,
      tagName: 'DIV',
      getAttribute: (attr: string) => {
        if (attr === 'data-key') return 'message-char-1';
        if (attr === 'data-index') return '0';
        if (attr === 'data-role') return 'character';
        if (attr === 'data-streaming') return isAttrStreaming ? 'true' : 'false';
        return null;
      },
      matches: () => false,
      closest: () => null,
      contains: () => false,
      querySelector: () => null,
      querySelectorAll: (sel: string) => {
        if (sel.includes('whitespace-pre-wrap')) {
          return [
            {
              nodeType: 1,
              tagName: 'DIV',
              childNodes: [{ nodeType: 3, nodeValue: currentText }],
              matches: () => false,
              contains: () => false,
            },
          ];
        }
        return [];
      },
      childNodes: [{ nodeType: 3, nodeValue: currentText }],
    });

    const stopButtonEl = {
      getAttribute: () => null,
      style: { display: 'block', visibility: 'visible' },
    };

    const mockDoc = {
      location: { href: 'https://zeta-ai.io/ko/rooms/room-stream-1' },
      documentElement: { scrollHeight: 400, clientHeight: 400, scrollTop: 0 },
      body: { scrollHeight: 400, clientHeight: 400, scrollTop: 0 },
      defaultView: {
        MutationObserver: FakeMutationObserver,
        getComputedStyle: () => ({ display: 'block', visibility: 'visible', opacity: '1' }),
      },
      querySelector: () => null,
      querySelectorAll: (sel: string) => {
        if (sel.includes('data-key^="message-"')) {
          return [createMockMessageEl()];
        }
        if (sel.includes('chat-stop-button')) {
          return isStopVisible ? [stopButtonEl] : [];
        }
        return [];
      },
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    } as unknown as Document;

    const snapshots: ChatObservationSnapshot[] = [];
    const observer = createZetaDomObserver({
      source: 'pingpong-frame',
      doc: mockDoc,
      quiescenceMs: 900,
      onSnapshot: (snap) => snapshots.push(snap),
    });

    observer.start();

    expect(snapshots).toHaveLength(1);
    expect(snapshots[0]?.isStreaming).toBe(true);
    expect(snapshots[0]?.messages[0]?.isFinalized).toBe(false);

    // 스트리밍 UI는 꺼졌지만 아직 quiescenceMs(900ms)가 지나지 않음
    isStopVisible = false;
    isAttrStreaming = false;
    currentText = '잠깐, 주말에 시간 있어?';
    observerHooks.trigger?.();
    vi.advanceTimersByTime(300);

    expect(observer.getSnapshot().isStreaming).toBe(true);
    expect(observer.getSnapshot().messages[0]?.isFinalized).toBe(false);

    // 500ms 후 텍스트가 한 번 더 바뀌면 안정화 타이머가 연장돼야 함
    vi.advanceTimersByTime(500);
    currentText = '잠깐, 주말에 시간 있어? 같이 커피 마실래?';
    observerHooks.trigger?.();
    vi.advanceTimersByTime(200);

    expect(observer.getSnapshot().isStreaming).toBe(true);
    expect(observer.getSnapshot().messages[0]?.isFinalized).toBe(false);

    // 마지막 텍스트 변경 후 900ms가 경과하면 확정됨
    vi.advanceTimersByTime(1000);
    const finalSnap = observer.getSnapshot();
    expect(finalSnap.isStreaming).toBe(false);
    expect(finalSnap.mutationKind).toBe('append');
    expect(finalSnap.messages[0]?.isFinalized).toBe(true);
    expect(finalSnap.messages[0]?.text).toBe('잠깐, 주말에 시간 있어? 같이 커피 마실래?');
    expect(finalSnap.messages[0]?.version).toBe(1);

    // reset() 및 stop() 정리 검증
    observer.reset('room-stream-2');
    expect(observer.getSnapshot().roomId).toBe('room-stream-2');

    const countBeforeStop = snapshots.length;
    observer.stop();
    expect(disconnectCount).toBe(1);

    vi.advanceTimersByTime(5000);
    expect(snapshots.length).toBe(countBeforeStop);
  });

  it('M2: detects oldest message deletion and full clear at scrollTop=0 even inside static Virtuoso containers, while preserving scrolled virtual unmounts', () => {
    vi.useFakeTimers();

    const observerHooks: { trigger: (() => void) | null } = { trigger: null };
    class FakeMutationObserver {
      private cb: () => void;
      constructor(cb: () => void) {
        this.cb = cb;
      }
      observe() {
        observerHooks.trigger = this.cb;
      }
      disconnect() {
        observerHooks.trigger = null;
      }
    }

    let domMessages: Array<{ id: string; index: number; role: 'user' | 'character'; text: string }> = [
      { id: 'message-0', index: 0, role: 'user', text: '첫 메시지' },
      { id: 'message-1', index: 1, role: 'character', text: '첫 응답' },
      { id: 'message-2', index: 2, role: 'user', text: '둘째 메시지' },
    ];
    let scrollTop = 0;
    let scrollHeight = 400;
    let listPaddingTopPx = 0;

    const virtuosoListEl = {
      getAttribute: (attr: string) =>
        attr === 'style' ? `padding-top: ${listPaddingTopPx}px; padding-bottom: 0px;` : null,
    };

    const virtuosoScrollerEl = {
      get scrollTop() {
        return scrollTop;
      },
      get scrollHeight() {
        return scrollHeight;
      },
      clientHeight: 400,
    };

    const makeMockMsgNode = (m: (typeof domMessages)[number]) => ({
      nodeType: 1,
      tagName: 'DIV',
      parentElement: virtuosoListEl,
      getAttribute: (attr: string) => {
        if (attr === 'data-key') return m.id;
        if (attr === 'data-index') return String(m.index);
        if (attr === 'data-role') return m.role;
        return null;
      },
      matches: () => false,
      closest: () => null,
      contains: () => false,
      querySelector: () => null,
      querySelectorAll: (sel: string) => {
        if (sel.includes('whitespace-pre-wrap')) {
          return [
            {
              nodeType: 1,
              tagName: 'DIV',
              childNodes: [{ nodeType: 3, nodeValue: m.text }],
              matches: () => false,
              contains: () => false,
            },
          ];
        }
        return [];
      },
      childNodes: [{ nodeType: 3, nodeValue: m.text }],
    });

    const mockDoc = {
      location: { href: 'https://zeta-ai.io/ko/rooms/room-m2' },
      documentElement: { scrollHeight: 400, clientHeight: 400, scrollTop: 0 },
      body: { scrollHeight: 400, clientHeight: 400, scrollTop: 0 },
      defaultView: {
        MutationObserver: FakeMutationObserver,
        getComputedStyle: (el: unknown) => {
          if (el === virtuosoListEl) {
            return { paddingTop: `${listPaddingTopPx}px`, paddingBottom: '0px' };
          }
          return { display: 'block', visibility: 'visible', opacity: '1' };
        },
      },
      querySelector: (sel: string) => {
        if (sel.includes('virtuoso-scroller')) return virtuosoScrollerEl;
        if (sel.includes('data-key^="message-"')) {
          const first = domMessages[0];
          return first ? makeMockMsgNode(first) : null;
        }
        return null;
      },
      querySelectorAll: (sel: string) => {
        if (sel.includes('data-key^="message-"')) {
          return domMessages.map(makeMockMsgNode);
        }
        if (sel.includes('virtuoso-item-list')) {
          return [virtuosoListEl];
        }
        return [];
      },
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    } as unknown as Document;

    const snapshots: ChatObservationSnapshot[] = [];
    const observer = createZetaDomObserver({
      source: 'pingpong-frame',
      doc: mockDoc,
      quiescenceMs: 300,
      onSnapshot: (snap) => snapshots.push(snap),
    });

    observer.start();
    expect(observer.getSnapshot().messages.map((m) => m.id)).toEqual([
      'message-0',
      'message-1',
      'message-2',
    ]);

    // 1) scrollTop === 0, padding === 0 상태에서 최상단 메시지 삭제 -> 반드시 delete로 감지되어야 함
    domMessages = [
      { id: 'message-1', index: 1, role: 'character', text: '첫 응답' },
      { id: 'message-2', index: 2, role: 'user', text: '둘째 메시지' },
    ];
    observerHooks.trigger?.();
    vi.advanceTimersByTime(200);

    expect(observer.getSnapshot().mutationKind).toBe('delete');
    expect(observer.getSnapshot().affectedMessageId).toBe('message-0');
    expect(observer.getSnapshot().messages.map((m) => m.id)).toEqual(['message-1', 'message-2']);

    // 2) 전체 메시지 삭제 (visible: []) at scrollTop === 0 -> 반드시 delete로 감지되고 타임라인이 비워져야 함
    domMessages = [];
    observerHooks.trigger?.();
    vi.advanceTimersByTime(200);

    expect(observer.getSnapshot().mutationKind).toBe('delete');
    expect(observer.getSnapshot().messages).toHaveLength(0);

    // 3) 대조군: 실제로 스크롤이 내려가고(scrollTop > 0, padding-top > 0) 상단 항목이 언마운트되면 isOffscreen=true로 보존
    domMessages = [
      { id: 'message-a', index: 0, role: 'user', text: 'A' },
      { id: 'message-b', index: 1, role: 'character', text: 'B' },
      { id: 'message-c', index: 2, role: 'user', text: 'C' },
    ];
    scrollHeight = 1200;
    scrollTop = 800;
    listPaddingTopPx = 0;
    observerHooks.trigger?.();
    vi.advanceTimersByTime(200);
    expect(observer.getSnapshot().messages).toHaveLength(3);

    listPaddingTopPx = 220;
    domMessages = [
      { id: 'message-b', index: 1, role: 'character', text: 'B' },
      { id: 'message-c', index: 2, role: 'user', text: 'C' },
    ];
    observerHooks.trigger?.();
    vi.advanceTimersByTime(200);

    expect(observer.getSnapshot().mutationKind).toBe('none');
    expect(observer.getSnapshot().messages).toHaveLength(3);
    expect(observer.getSnapshot().messages.find((m) => m.id === 'message-a')?.isOffscreen).toBe(true);

    observer.stop();
  });

  it('detects tail deletion in a scrolled room when scrollHeight shrinks and browser clamps scrollTop', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-01-01T00:00:00.000Z'));

    const observerHooks: { trigger: (() => void) | null } = { trigger: null };
    const scrollHooks: { trigger: (() => void) | null } = { trigger: null };

    class FakeMutationObserver {
      private cb: () => void;
      constructor(cb: () => void) {
        this.cb = cb;
      }
      observe() {
        observerHooks.trigger = this.cb;
      }
      disconnect() {
        observerHooks.trigger = null;
      }
    }

    let domMessages: Array<{ id: string; index: number; role: 'user' | 'character'; text: string }> = [
      { id: 'message-1', index: 1, role: 'character', text: '인트로' },
      { id: 'message-2', index: 2, role: 'user', text: '1턴 질문' },
      { id: 'message-3', index: 3, role: 'character', text: '1턴 답변' },
      { id: 'message-4', index: 4, role: 'user', text: '2턴 질문' },
      { id: 'message-5', index: 5, role: 'character', text: '2턴 답변' },
    ];
    let scrollHeight = 1600;
    let scrollTop = 1200; // clientHeight 400 -> distanceToBottom = 0
    let paddingBottomPx = 0;

    const virtuosoListEl = {
      getAttribute: (attr: string) =>
        attr === 'style' ? `padding-top: 200px; padding-bottom: ${paddingBottomPx}px;` : null,
    };

    const virtuosoScrollerEl = {
      get scrollTop() {
        return scrollTop;
      },
      get scrollHeight() {
        return scrollHeight;
      },
      clientHeight: 400,
    };

    const makeMockMsgNode = (m: (typeof domMessages)[number]) => ({
      nodeType: 1,
      tagName: 'DIV',
      parentElement: virtuosoListEl,
      getAttribute: (attr: string) => {
        if (attr === 'data-key') return m.id;
        if (attr === 'data-index') return String(m.index);
        if (attr === 'data-role') return m.role;
        return null;
      },
      matches: () => false,
      closest: () => null,
      contains: () => false,
      querySelector: () => null,
      querySelectorAll: (sel: string) => {
        if (sel.includes('whitespace-pre-wrap')) {
          return [
            {
              nodeType: 1,
              tagName: 'DIV',
              childNodes: [{ nodeType: 3, nodeValue: m.text }],
              matches: () => false,
              contains: () => false,
            },
          ];
        }
        return [];
      },
      childNodes: [{ nodeType: 3, nodeValue: m.text }],
    });

    const mockDoc = {
      location: { href: 'https://zeta-ai.io/ko/rooms/room-scroll-delete' },
      documentElement: { scrollHeight: 400, clientHeight: 400, scrollTop: 0 },
      body: { scrollHeight: 400, clientHeight: 400, scrollTop: 0 },
      defaultView: {
        MutationObserver: FakeMutationObserver,
        getComputedStyle: (el: unknown) => {
          if (el === virtuosoListEl) {
            return { paddingTop: '200px', paddingBottom: `${paddingBottomPx}px` };
          }
          return { display: 'block', visibility: 'visible', opacity: '1' };
        },
      },
      querySelector: (sel: string) => {
        if (sel.includes('virtuoso-scroller')) return virtuosoScrollerEl;
        if (sel.includes('data-key^="message-"')) {
          const first = domMessages[0];
          return first ? makeMockMsgNode(first) : null;
        }
        return null;
      },
      querySelectorAll: (sel: string) => {
        if (sel.includes('data-key^="message-"')) {
          return domMessages.map(makeMockMsgNode);
        }
        if (sel.includes('virtuoso-item-list')) {
          return [virtuosoListEl];
        }
        return [];
      },
      addEventListener: vi.fn((event: string, cb: () => void) => {
        if (event === 'scroll') scrollHooks.trigger = cb;
      }),
      removeEventListener: vi.fn(),
    } as unknown as Document;

    const observer = createZetaDomObserver({
      source: 'pingpong-frame',
      doc: mockDoc,
      quiescenceMs: 300,
      onSnapshot: () => {},
    });

    observer.start();
    expect(observer.getSnapshot().messages).toHaveLength(5);

    // 마지막 2개 메시지(message-4, message-5) 삭제 -> scrollHeight 축소 + 브라우저의 scrollTop 자동 감소 + scroll 이벤트 발생
    domMessages = domMessages.slice(0, 3);
    scrollHeight = 1280;
    scrollTop = 880;
    scrollHooks.trigger?.();
    observerHooks.trigger?.();
    vi.advanceTimersByTime(200);

    const afterDelete = observer.getSnapshot();
    expect(afterDelete.mutationKind).toBe('delete');
    expect(afterDelete.deletedMessageIds).toEqual(['message-4', 'message-5']);
    expect(afterDelete.messages.map((m) => m.id)).toEqual(['message-1', 'message-2', 'message-3']);

    // 대조군: 사용자가 위로 스크롤해(isNearBottom=false, paddingBottom > 0) 하단이 가상 스크롤 언마운트되면 보존되어야 함
    scrollTop = 200;
    paddingBottomPx = 300;
    domMessages = domMessages.slice(0, 2);
    scrollHooks.trigger?.();
    observerHooks.trigger?.();
    vi.advanceTimersByTime(200);

    const afterScrollUp = observer.getSnapshot();
    expect(afterScrollUp.mutationKind).toBe('none');
    expect(afterScrollUp.messages.map((m) => m.id)).toEqual(['message-1', 'message-2', 'message-3']);
    expect(afterScrollUp.messages.find((m) => m.id === 'message-3')?.isOffscreen).toBe(true);

    observer.stop();
  });

  it('extracts live Zeta user (.bg-bubble-user + avatar), character (local-reply-*), and active swiper slide only', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-01-01T00:00:00.000Z'));

    const makeTextNode = (text: string) => ({
      nodeType: 1,
      tagName: 'DIV',
      childNodes: [{ nodeType: 3, nodeValue: text }],
      matches: () => false,
      contains: () => false,
    });

    const userAvatarEl = {
      currentSrc: 'https://cdn.zeta-ai.io/profile-image/guest.png',
      getAttribute: (a: string) => (a === 'src' ? 'https://cdn.zeta-ai.io/profile-image/guest.png' : null),
    };
    const charAvatarEl = {
      currentSrc: 'https://cdn.zeta-ai.io/profile-image/yuna.png',
      getAttribute: (a: string) =>
        a === 'src' ? 'https://cdn.zeta-ai.io/profile-image/yuna.png' : a === 'alt' ? '최유나' : null,
    };

    // index 20: 실제 제타 사용자 메시지 (아바타 + caption1 'Guest' + .bg-bubble-user + .self-end)
    const userItem = {
      nodeType: 1,
      tagName: 'DIV',
      getAttribute: (attr: string) =>
        attr === 'data-key'
          ? 'message-MESSAGE-8202507059108-O1qO'
          : attr === 'data-index'
            ? '20'
            : null,
      hasAttribute: (attr: string) => attr === 'data-key' || attr === 'data-index',
      matches: () => false,
      closest: () => null,
      contains: () => false,
      querySelector: (sel: string) => {
        if (sel.includes('.swiper-slide-active')) return null;
        if (sel.includes('.bg-bubble-user') || sel.includes('.self-end')) return {};
        if (sel.includes('profile-image')) return userAvatarEl;
        if (sel.includes('caption1')) return { textContent: 'Guest' };
        return null;
      },
      querySelectorAll: (sel: string) =>
        sel.includes('whitespace-pre-wrap')
          ? [makeTextNode('여기 공기가 너무 탁하네요. 저쪽 테이블로 피해 있을까요?')]
          : [],
      childNodes: [],
    };

    // index 21: 실제 제타 캐릭터 답변 (data-key="local-reply-6" + .bg-gray-sub1 + .self-start)
    const charReply1 = {
      nodeType: 1,
      tagName: 'DIV',
      getAttribute: (attr: string) =>
        attr === 'data-key' ? 'local-reply-6' : attr === 'data-index' ? '21' : null,
      hasAttribute: (attr: string) => attr === 'data-key' || attr === 'data-index',
      matches: () => false,
      closest: () => null,
      contains: () => false,
      querySelector: (sel: string) => {
        if (sel.includes('.swiper-slide-active')) return null;
        if (sel.includes('.bg-gray-sub1') || sel.includes('.self-start')) return {};
        if (sel.includes('profile-image')) return charAvatarEl;
        if (sel.includes('caption1')) return { textContent: '최유나' };
        return null;
      },
      querySelectorAll: (sel: string) =>
        sel.includes('whitespace-pre-wrap')
          ? [makeTextNode('네, 좋아요. 저도 잠깐 숨 좀 돌리고 싶었어요.')]
          : [],
      childNodes: [],
    };

    // index 23: Swiper 래핑된 최신 캐릭터 답변 (활성 슬라이드 본문만 추출해야 함)
    const activeSlideEl = {
      nodeType: 1,
      tagName: 'DIV',
      getAttribute: () => null,
      hasAttribute: () => false,
      matches: () => false,
      closest: () => null,
      contains: () => false,
      querySelector: (sel: string) => {
        if (sel.includes('.bg-gray-sub1') || sel.includes('.self-start')) return {};
        if (sel.includes('profile-image')) return charAvatarEl;
        if (sel.includes('caption1')) return { textContent: '최유나' };
        return null;
      },
      querySelectorAll: (sel: string) =>
        sel.includes('whitespace-pre-wrap')
          ? [makeTextNode('의자를 빼주는 그 작은 배려에 유나가 살짝 미소 지었다. "고마워요."')]
          : [],
      childNodes: [],
    };
    const previousSignal = { closest: () => ({}) };
    const activeSignal = { closest: () => activeSlideEl };
    const commonSignal = { closest: () => null };
    const signals = new Map<string, unknown[]>([
      [ZETA_SELECTORS.STREAMING_ATTR, [previousSignal]],
      [ZETA_SELECTORS.STREAMING_LOADER, [previousSignal]],
    ]);
    const swiperCharReply = {
      nodeType: 1,
      tagName: 'DIV',
      getAttribute: (attr: string) =>
        attr === 'data-key' ? 'local-reply-7' : attr === 'data-index' ? '23' : null,
      hasAttribute: (attr: string) => attr === 'data-key' || attr === 'data-index',
      matches: () => false,
      closest: () => null,
      contains: () => false,
      querySelector: (sel: string) => {
        if (sel.includes('.swiper-slide-active')) return activeSlideEl;
        return signals.get(sel)?.[0] ?? null;
      },
      // 전체 요소에서 querySelectorAll을 잘못 호출하면 비활성 슬라이드 본문이 섞인다.
      querySelectorAll: (sel: string) =>
        sel.includes('whitespace-pre-wrap')
          ? [
              makeTextNode('의자를 빼주는 그 작은 배려에 유나가 살짝 미소 지었다. "고마워요."'),
              makeTextNode('비활성 슬라이드의 다른 재생성 답변'),
            ]
          : signals.get(sel) ?? [],
      childNodes: [],
    };

    // 비메시지 항목 (날짜 구분선) -> 제외되어야 함
    const dividerItem = {
      nodeType: 1,
      tagName: 'DIV',
      getAttribute: (attr: string) =>
        attr === 'data-key' ? 'date-divider-1' : attr === 'data-index' ? '19' : null,
      hasAttribute: (attr: string) => attr === 'data-key' || attr === 'data-index',
      matches: () => false,
      closest: () => null,
      contains: () => false,
      querySelector: () => null,
      querySelectorAll: () => [],
      childNodes: [{ nodeType: 3, nodeValue: '오늘' }],
    };

    const mockDoc = {
      location: { href: 'https://frame.pingpong.ai/v2/index.html' },
      documentElement: { scrollHeight: 400, clientHeight: 400, scrollTop: 0 },
      body: { scrollHeight: 400, clientHeight: 400, scrollTop: 0 },
      defaultView: {
        getComputedStyle: () => ({ display: 'block', visibility: 'visible', opacity: '1' }),
      },
      querySelector: () => null,
      querySelectorAll: (sel: string) => {
        if (sel.includes('local-reply-')) {
          return [dividerItem, userItem, charReply1, swiperCharReply];
        }
        return [];
      },
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    } as unknown as Document;

    const observer = createZetaDomObserver({
      source: 'pingpong-frame',
      doc: mockDoc,
      quiescenceMs: 300,
      onSnapshot: () => {},
    });

    observer.start();
    const msgs = observer.getSnapshot().messages;
    expect(msgs).toHaveLength(3);

    expect(msgs[0]?.id).toBe('message-MESSAGE-8202507059108-O1qO');
    expect(msgs[0]?.index).toBe(20);
    expect(msgs[0]?.role).toBe('user');

    expect(msgs[1]?.id).toBe('local-reply-6');
    expect(msgs[1]?.index).toBe(21);
    expect(msgs[1]?.role).toBe('character');
    expect(msgs[1]?.speakerName).toBe('최유나');

    expect(msgs[2]?.id).toBe('local-reply-7');
    expect(msgs[2]?.index).toBe(23);
    expect(msgs[2]?.role).toBe('character');
    expect(msgs[2]?.text).toBe('의자를 빼주는 그 작은 배려에 유나가 살짝 미소 지었다. "고마워요."');
    expect(msgs[2]?.text).not.toContain('비활성 슬라이드');
    expect(msgs[2]?.isFinalized).toBe(true);
    expect(observer.getSnapshot().isStreaming).toBe(false);

    // 비활성 슬라이드 신호가 먼저 있어도 뒤의 활성 신호와 공통 로더는 유효하다.
    signals.set(ZETA_SELECTORS.STREAMING_ATTR, [previousSignal, activeSignal]);
    observer.reset();
    expect(observer.getSnapshot().messages[2]?.isFinalized).toBe(false);
    signals.set(ZETA_SELECTORS.STREAMING_ATTR, [previousSignal]);
    signals.set(ZETA_SELECTORS.STREAMING_LOADER, [previousSignal, commonSignal]);
    observer.reset();
    expect(observer.getSnapshot().isStreaming).toBe(true);

    signals.set(ZETA_SELECTORS.STREAMING_LOADER, [previousSignal]);
    vi.advanceTimersByTime(350);
    expect(observer.getSnapshot().messages[2]?.isFinalized).toBe(true);

    observer.stop();
  });

  it('L4: excludes broad .animate-pulse from streaming loader selectors so pulsing badges do not stall finalization', () => {
    expect(ZETA_SELECTORS.STREAMING_LOADER).not.toContain('.animate-pulse');
    expect(ZETA_SELECTORS.STREAMING_LOADER).toContain('[data-testid="streaming-indicator"]');
    expect(ZETA_SELECTORS.STREAMING_LOADER).toContain('.streaming-cursor');
  });

  it('classifies live Zeta narrator box (.bg-gray-main + .text-gray-200 + decorative .self-end) as narrator, not user', () => {
    const makeTextNode = (text: string) => ({
      nodeType: 1,
      tagName: 'DIV',
      childNodes: [{ nodeType: 3, nodeValue: text }],
      matches: () => false,
      contains: () => false,
    });

    // 실제 제타 내레이터 상자는 .bg-gray-main 안에 .text-gray-200 및 장식용 div.pointer-events-none.self-end를 포함한다.
    const narratorItem = {
      nodeType: 1,
      tagName: 'DIV',
      getAttribute: (attr: string) =>
        attr === 'data-key'
          ? 'message-MESSAGE-8202503442507-EYXE'
          : attr === 'data-index'
            ? '1'
            : null,
      hasAttribute: (attr: string) => attr === 'data-key' || attr === 'data-index',
      matches: () => false,
      closest: () => null,
      contains: () => false,
      querySelector: (sel: string) => {
        if (sel.includes('.bg-gray-main .text-gray-200')) return {};
        if (sel.includes('.self-end') && !sel.includes(':not(.pointer-events-none)')) return {};
        return null;
      },
      querySelectorAll: (sel: string) =>
        sel.includes('whitespace-pre-wrap')
          ? [makeTextNode('작전 복귀 후 찾아온 짧은 휴식 시간. 대기실 소파에 늘어진 재욱이 라이터를 굴렸다.')]
          : [],
      childNodes: [],
    };

    const mockDoc = {
      location: { href: 'https://frame.pingpong.ai/v2/index.html' },
      documentElement: { scrollHeight: 400, clientHeight: 400, scrollTop: 0 },
      body: { scrollHeight: 400, clientHeight: 400, scrollTop: 0 },
      defaultView: {
        getComputedStyle: () => ({ display: 'block', visibility: 'visible', opacity: '1' }),
      },
      querySelector: () => null,
      querySelectorAll: (sel: string) => (sel.includes('local-reply-') ? [narratorItem] : []),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    } as unknown as Document;

    const observer = createZetaDomObserver({
      source: 'pingpong-frame',
      doc: mockDoc,
      quiescenceMs: 300,
      onSnapshot: () => {},
    });

    observer.start();
    const msgs = observer.getSnapshot().messages;
    expect(msgs).toHaveLength(1);
    expect(msgs[0]?.role).toBe('narrator');
    observer.stop();
  });

  it('holds streaming during mid-stream silence while chat-send-button remains disabled and finalizes once re-enabled', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-01-01T00:00:00.000Z'));

    const observerHooks: { trigger: (() => void) | null } = { trigger: null };
    class MockMutationObserver {
      constructor(cb: () => void) {
        observerHooks.trigger = cb;
      }
      observe() {}
      disconnect() {}
    }

    let sendDisabled = true;
    let replyText = '재욱의 눈이 느긋하게 휘었다.';

    const makeTextNode = (getText: () => string) => ({
      nodeType: 1,
      tagName: 'DIV',
      get childNodes() {
        return [{ nodeType: 3, nodeValue: getText() }];
      },
      matches: () => false,
      contains: () => false,
    });

    const charReplyEl = {
      nodeType: 1,
      tagName: 'DIV',
      getAttribute: (attr: string) =>
        attr === 'data-key' ? 'local-reply-1' : attr === 'data-index' ? '4' : null,
      hasAttribute: (attr: string) => attr === 'data-key' || attr === 'data-index',
      matches: () => false,
      closest: () => null,
      contains: () => false,
      querySelector: (sel: string) => {
        if (sel.includes('.bg-gray-sub1') || sel.includes('.self-start')) return {};
        return null;
      },
      querySelectorAll: (sel: string) =>
        sel.includes('whitespace-pre-wrap') ? [makeTextNode(() => replyText)] : [],
      childNodes: [],
    };

    const disabledSendEl = {
      getBoundingClientRect: () => ({ width: 32, height: 32 }),
    };

    const mockDoc = {
      location: { href: 'https://frame.pingpong.ai/v2/index.html' },
      documentElement: { scrollHeight: 400, clientHeight: 400, scrollTop: 0 },
      body: { scrollHeight: 400, clientHeight: 400, scrollTop: 0 },
      defaultView: {
        MutationObserver: MockMutationObserver,
        getComputedStyle: () => ({ display: 'block', visibility: 'visible', opacity: '1' }),
      },
      querySelector: (sel: string) => {
        if (sel.includes('chat-send-button') && sendDisabled) return disabledSendEl;
        return null;
      },
      querySelectorAll: (sel: string) => (sel.includes('local-reply-') ? [charReplyEl] : []),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    } as unknown as Document;

    const observer = createZetaDomObserver({
      source: 'pingpong-frame',
      doc: mockDoc,
      quiescenceMs: 900,
      onSnapshot: () => {},
    });

    observer.start();
    expect(observer.getSnapshot().isStreaming).toBe(true);
    expect(observer.getSnapshot().messages[0]?.isFinalized).toBe(false);

    // 2초간 청크 공백이 생겨도 chat-send-button이 disabled면 조기 확정하지 않아야 한다.
    vi.advanceTimersByTime(2200);
    expect(observer.getSnapshot().isStreaming).toBe(true);
    expect(observer.getSnapshot().messages[0]?.isFinalized).toBe(false);

    // 이어서 나머지 텍스트가 도착하고 전송 버튼이 다시 활성화되면 확정되어야 한다.
    replyText = '재욱의 눈이 느긋하게 휘었다. "오, 제법인데? 마음에 드네."';
    sendDisabled = false;
    observerHooks.trigger?.();
    vi.advanceTimersByTime(200);
    // 전송 버튼 해제 직후 텍스트가 변했으므로 quiescenceMs(900ms) 대기 후 확정
    expect(observer.getSnapshot().isStreaming).toBe(true);

    vi.advanceTimersByTime(950);
    expect(observer.getSnapshot().isStreaming).toBe(false);
    expect(observer.getSnapshot().messages[0]?.isFinalized).toBe(true);
    expect(observer.getSnapshot().messages[0]?.version).toBe(1);

    observer.stop();
  });

  it('reconciles Zeta pending-user-message -> server message ID swap without emitting delete', () => {
    const first = reconcileTimeline({
      previous: [],
      visible: [
        makeDomMsg({ id: 'message-1', index: 2, role: 'character', text: '안녕?' }),
        makeDomMsg({ id: 'pending-user-message', index: 3, role: 'user', text: '반가워!' }),
      ],
      isNearBottom: true,
      scrollMoved: false,
      hasVirtualSpacer: false,
      now: 1000,
    });

    expect(first.messages.map((m) => m.id)).toEqual(['message-1', 'pending-user-message']);

    const synced = reconcileTimeline({
      previous: first.messages,
      visible: [
        makeDomMsg({ id: 'message-1', index: 2, role: 'character', text: '안녕?' }),
        makeDomMsg({ id: 'message-MESSAGE-8202503356664-gbTv', index: 3, role: 'user', text: '반가워!' }),
      ],
      isNearBottom: true,
      scrollMoved: false,
      hasVirtualSpacer: false,
      now: 2500,
    });

    expect(synced.mutationKind).toBe('none');
    expect(synced.deletedIds).toEqual([]);
    expect(synced.messages.map((m) => m.id)).toEqual([
      'message-1',
      'message-MESSAGE-8202503356664-gbTv',
    ]);
    expect(synced.messages[1]?.version).toBe(1);
    expect(synced.messages[1]?.firstSeenAt).toBe(1000);
  });
});

// 타입 호환성 확인용 컴파일 가드
const _observedTypeCheck: ObservedMessage | null = null;
void _observedTypeCheck;
