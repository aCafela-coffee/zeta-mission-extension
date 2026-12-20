import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { STORAGE_KEYS } from '../../src/shared/config';
import type { RoomMissionState } from '../../src/shared/types';
import {
  buildGenerateContentResponse,
  DEFAULT_MISSION_SET_A,
  DEFAULT_MISSION_SET_B,
  launchExtensionSession,
  rectsOverlap,
  type ExtensionSession,
} from './helpers/extensionHarness';

const FAKE_API_KEY = 'FAKE-ZSM-E2E-TEST-KEY-DO-NOT-USE';

declare global {
  interface Window {
    __zetaSim: {
      setCharacter: (name: string, avatarUrl?: string, introText?: string) => void;
      addUserMessage: (id: string | null, text: string) => string;
      addCharacterMessage: (id: string, text: string, variantLabel?: string) => void;
      startCharacterStream: (id: string, initialText: string) => void;
      updateCharacterStream: (id: string, text: string) => void;
      finishCharacterStream: (id: string, finalText: string) => void;
      editMessage: (id: string, newText: string) => boolean;
      deleteMessage: (id: string) => boolean;
      deleteMessagesAndReindex: (ids: string[]) => number;
      regenerateTailMessage: (
        oldId: string,
        newId: string,
        newText: string,
        variantLabel?: string,
      ) => boolean;
      simulateVirtualScrollUnmount: (id: string) => boolean;
      navigateRoom: (
        roomId: string,
        characterName?: string,
        initialMessages?: Array<{ id: string; role: 'user' | 'character'; text: string }>,
      ) => void;
      triggerDuplicateMutation: () => void;
      clearMessages: () => void;
    };
  }
}

async function grantConsentAndKeyAndStartMissions(
  session: ExtensionSession,
  page: Page,
  missions = DEFAULT_MISSION_SET_A,
): Promise<void> {
  await session.configureApiKeyViaOptions(FAKE_API_KEY);
  await session.enqueueMock({
    match: 'generate',
    body: buildGenerateContentResponse(missions),
  });

  await page.getByTestId('zsm-entry-btn').click();

  const acceptBtn = page.getByTestId('zsm-consent-accept');
  const missionItems = page.getByTestId('zsm-mission-item');

  await Promise.race([
    acceptBtn.waitFor({ state: 'visible', timeout: 5_000 }).catch(() => undefined),
    missionItems.first().waitFor({ state: 'visible', timeout: 5_000 }).catch(() => undefined),
  ]);

  if (await acceptBtn.isVisible()) {
    await acceptBtn.click();
  }

  await expect(page.getByTestId('zsm-popover')).toBeVisible();
  await expect(page.getByTestId('zsm-active-card')).toBeVisible();
  await expect(missionItems).toHaveCount(3);
  for (let i = 0; i < 3; i += 1) {
    await expect(missionItems.nth(i)).toHaveAttribute('data-mission-status', 'active');
  }
}

async function assertCompactRightEdgeEntryButton(page: Page): Promise<void> {
  const entryBtn = page.getByTestId('zsm-entry-btn');
  await expect(entryBtn).toBeVisible();
  await expect(page.getByTestId('zsm-history-btn')).toHaveCount(0);
  await expect(page.getByTestId('zsm-toggle-collapse')).toHaveCount(0);

  const entryBox = await entryBtn.boundingBox();
  const headerBox = await page.getByTestId('scene-header').boundingBox();
  expect(entryBox).not.toBeNull();
  expect(headerBox).not.toBeNull();

  // 최소 단일 플로팅 버튼은 120px 이하의 콤팩트 너비로 우측 끝에 정렬되어 상단 좌측·중앙 영역을 비워 둔다.
  expect(entryBox!.width).toBeLessThanOrEqual(120);
  const headerCenterX = headerBox!.x + headerBox!.width / 2;
  expect(entryBox!.x).toBeGreaterThan(headerCenterX);
}

test.describe('Zeta Secret Mission — 3개 동시 진행 미션 E2E', () => {
  let session: ExtensionSession | null = null;

  test.afterEach(async () => {
    if (session) {
      await session.close();
      session = null;
    }
  });

  test('1. 최초 실행, 최소 단일 진입 버튼, 동의 거절, 키 누락: Gemini 호출 0회 및 기존 채팅 정상 동작', async () => {
    session = await launchExtensionSession();
    const page = await session.openZetaRoom('room-consent-1');

    // 팝오버 닫힘 기본 상태: 우측 끝 단일 '미션' 버튼만 표시
    const entryBtn = page.getByTestId('zsm-entry-btn');
    await expect(entryBtn).toHaveText('미션');
    await expect(page.getByTestId('zsm-popover')).toHaveCount(0);
    await assertCompactRightEdgeEntryButton(page);

    // 미션 버튼 클릭 -> 최초 동의 모달 표시
    await entryBtn.click();
    await expect(page.locator('#zsm-consent-title')).toHaveText('미션 시작 전 안내');

    // 거절 클릭 -> 모달 닫힘, 팝오버 닫힘 유지, Gemini 호출 0회
    await page.getByTestId('zsm-consent-decline').click();
    await expect(page.locator('[role="dialog"]')).toHaveCount(0);
    await expect(page.getByTestId('zsm-popover')).toHaveCount(0);
    expect(await session.getMockCallCount()).toBe(0);

    // 거절 상태에서도 제타 채팅 입력 및 전송이 정상 동작해야 함
    const textarea = page.locator('textarea[placeholder="내용 입력하기"]');
    await textarea.fill('선배, 오늘 도서관에 사람 많네요.');
    await page.getByTestId('chat-send-button').click();
    await expect(page.locator('.self-end.bg-primary-400')).toContainText(
      '선배, 오늘 도서관에 사람 많네요.',
    );

    // 다시 미션 클릭 -> 동의 수락하더라도 API 키 누락 시 키 설정 안내로 전환, Gemini 호출 0회
    await entryBtn.click();
    await page.getByTestId('zsm-consent-accept').click();
    await expect(page.locator('#zsm-consent-title')).toHaveText('Gemini API 키 설정이 필요해요');
    await expect(page.getByTestId('zsm-open-settings-btn')).toBeVisible();
    expect(await session.getMockCallCount()).toBe(0);
  });

  test('2. 생성, 다시 뽑기, 잘못된 응답: 선택 모달 없이 팝오버 내 3개 즉시 동시 활성화, 오류 시 기존 3개 유지 후 복구', async () => {
    session = await launchExtensionSession();
    const page = await session.openZetaRoom('room-generate-2');

    // 실제 options.html UI로 가짜 API 키 입력
    await session.configureApiKeyViaOptions(FAKE_API_KEY);
    await session.enqueueMock({
      match: 'generate',
      body: buildGenerateContentResponse(DEFAULT_MISSION_SET_A),
    });

    await page.getByTestId('zsm-entry-btn').click();
    await page.getByTestId('zsm-consent-accept').click();

    const popover = page.getByTestId('zsm-popover');
    const activeCard = page.getByTestId('zsm-active-card');
    const items = page.getByTestId('zsm-mission-item');
    await expect(popover).toBeVisible();
    await expect(activeCard).toBeVisible();
    await expect(items).toHaveCount(3);

    // 선택 모달 / 선택 카드 / "선택" 버튼이 Shadow DOM에 단 하나도 없어야 함
    await expect(page.getByTestId('zsm-mission-card')).toHaveCount(0);
    const selectButtonCount = await page.evaluate(() => {
      const host = document.querySelector('zeta-secret-mission-root');
      const root = host?.shadowRoot;
      if (!root) return -1;
      return Array.from(root.querySelectorAll('button')).filter((btn) =>
        (btn.textContent ?? '').includes('선택'),
      ).length;
    });
    expect(selectButtonCount).toBe(0);

    // 서로 다른 3개 미션이 모두 active 상태로 팝오버 미션 탭에 즉시 활성화됨 (제목 없이 내용만 표시)
    const initialDescs = await items.locator('.zsm-mission-item-desc').allTextContents();
    expect(new Set(initialDescs).size).toBe(3);
    expect(initialDescs).toEqual(DEFAULT_MISSION_SET_A.map((m) => m.description));
    for (let i = 0; i < 3; i += 1) {
      await expect(items.nth(i)).toHaveAttribute('data-mission-status', 'active');
    }

    // 보안 헤더 검증: x-goog-api-key 사용, 쿼리 파라미터(?key=) 미사용
    const genCalls = await session.getMockCalls('generate');
    expect(genCalls.length).toBe(1);
    expect(genCalls[0]?.hasApiKeyHeader).toBe(true);
    expect(genCalls[0]?.hasQueryKey).toBe(false);

    // 다시 뽑기 시 잘못된 JSON 응답 -> 기존 3개 미션 유지 + 오류 배너 표시
    await session.enqueueMock({
      match: 'generate',
      status: 200,
      body: '{invalid-json-payload',
    });
    await page.getByTestId('zsm-reroll-btn').click();

    await expect(page.getByTestId('zsm-error-banner')).toBeVisible();
    await expect(items).toHaveCount(3);
    await expect(items.locator('.zsm-mission-item-desc')).toHaveText(
      DEFAULT_MISSION_SET_A.map((m) => m.description),
    );

    // 정상 응답으로 다시 뽑기 -> 새로운 3개 미션으로 교체 및 오류 해소
    await session.enqueueMock({
      match: 'generate',
      body: buildGenerateContentResponse(DEFAULT_MISSION_SET_B),
    });
    await page.getByTestId('zsm-reroll-btn').click();

    await expect(page.getByTestId('zsm-error-banner')).toHaveCount(0);
    await expect(items).toHaveCount(3);
    await expect(items.locator('.zsm-mission-item-desc')).toHaveText(
      DEFAULT_MISSION_SET_B.map((m) => m.description),
    );
  });

  test('개별 재생성 429 후 새로고침해도 다시 시도는 해당 카드만 교체한다', async () => {
    session = await launchExtensionSession();
    const room = 'room-single-retry';
    const page = await session.openZetaRoom(room);
    await grantConsentAndKeyAndStartMissions(session, page);
    const items = page.getByTestId('zsm-mission-item');
    const readState = () => session!.serviceWorker.evaluate(async ({ key, room }) => {
      const data = await chrome.storage.local.get(key);
      return (data[key] as Record<string, RoomMissionState>)[room]!;
    }, { key: STORAGE_KEYS.LOCAL_ROOMS, room });
    await items.nth(0).getByTestId('zsm-hint-btn').click();
    await session.enqueueMock({ match: 'generate', status: 429, body: { error: { message: 'Resource exhausted' } } });
    await items.nth(1).getByTestId('zsm-regenerate-btn').click();
    await expect(page.getByTestId('zsm-retry-btn')).toBeVisible();
    await expect.poll(async () => (await readState()).error?.code).toBe('RATE_LIMITED');
    const before = await readState();
    expect(before.error?.retryMissionId).toBe(before.missions[1]!.id);
    await page.reload();
    await page.getByTestId('zsm-entry-btn').click();
    await expect(items.nth(0).getByTestId('zsm-hint-box')).toBeVisible();
    const replacement = DEFAULT_MISSION_SET_B[0]!;
    await session.enqueueMock({ match: 'generate', body: buildGenerateContentResponse([replacement]) });
    await page.getByTestId('zsm-retry-btn').click();
    await expect(items.nth(1)).toContainText(replacement.description);
    await expect(page.getByTestId('zsm-error-banner')).toHaveCount(0);
    await expect.poll(async () => (await readState()).missions[1]!.id).not.toBe(before.missions[1]!.id);
    const after = await readState();
    expect(after.missions[0]).toEqual(before.missions[0]);
    expect(after.missions[2]).toEqual(before.missions[2]);
    expect(await session.getMockCallCount('generate')).toBe(3);
  });

  test('개별 재생성 실패 후 전체 재생성을 선택하면 키 복구 후에도 전체를 교체한다', async () => {
    session = await launchExtensionSession();
    const page = await session.openZetaRoom('room-reroll-recovery');
    await grantConsentAndKeyAndStartMissions(session, page);
    await session.enqueueMock({ match: 'generate', status: 429, body: { error: { message: 'Resource exhausted' } } });
    await page.getByTestId('zsm-regenerate-btn').first().click();
    await expect(page.getByTestId('zsm-retry-btn')).toBeVisible();

    await session.serviceWorker.evaluate((key) => chrome.storage.session.remove(key), STORAGE_KEYS.SESSION_API_KEY);
    const recheck = page.getByTestId('zsm-recheck-key-btn');
    await page.getByTestId('zsm-retry-btn').click();
    await expect(recheck).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(recheck).toHaveCount(0);
    await page.getByTestId('zsm-reroll-btn').click();
    await expect(recheck).toBeVisible();
    expect(await session.getMockCallCount('generate')).toBe(2);
    await session.configureApiKeyViaOptions(FAKE_API_KEY);
    await session.enqueueMock({ match: 'generate', body: buildGenerateContentResponse(DEFAULT_MISSION_SET_B) });
    await recheck.click();
    await expect(page.getByTestId('zsm-mission-item-desc')).toHaveText(
      DEFAULT_MISSION_SET_B.map((mission) => mission.description),
    );
    await expect(page.getByTestId('zsm-error-banner')).toHaveCount(0);
    expect(await session.getMockCallCount('generate')).toBe(3);
  });

  test('두 카드가 같은 후보를 동시에 받으면 늦은 교체를 보류하고 키 복구 후 해당 카드만 재시도한다', async () => {
    session = await launchExtensionSession();
    const page = await session.openZetaRoom('room-duplicate-replacement');
    await grantConsentAndKeyAndStartMissions(session, page);
    const items = page.getByTestId('zsm-mission-item');
    const [first, second] = DEFAULT_MISSION_SET_B;
    const body = buildGenerateContentResponse([first!]);
    await session.enqueueMocks([{ match: 'generate', body, delayMs: 1200 }, { match: 'generate', body }]);
    await items.nth(0).getByTestId('zsm-regenerate-btn').click();
    await expect.poll(() => session!.getMockCallCount('generate')).toBe(2);
    await items.nth(1).getByTestId('zsm-regenerate-btn').click();
    await expect(items.nth(1)).toContainText(first!.description);
    await expect(page.getByTestId('zsm-error-banner')).toContainText('중복');
    await expect(items.nth(0)).toContainText(DEFAULT_MISSION_SET_A[0]!.description);
    await session.serviceWorker.evaluate((key) => chrome.storage.session.remove(key), STORAGE_KEYS.SESSION_API_KEY);
    await page.getByTestId('zsm-retry-btn').click();
    await expect(page.getByTestId('zsm-recheck-key-btn')).toBeVisible();
    expect(await session.getMockCallCount('generate')).toBe(3);
    await session.configureApiKeyViaOptions(FAKE_API_KEY);
    await session.enqueueMock({ match: 'generate', body: buildGenerateContentResponse([second!]) });
    await page.getByTestId('zsm-recheck-key-btn').click();
    await expect(items.locator('.zsm-mission-item-desc')).toHaveText([
      second!.description, first!.description, DEFAULT_MISSION_SET_A[2]!.description,
    ]);
    await expect(page.getByTestId('zsm-error-banner')).toHaveCount(0);
    expect(await session.getMockCallCount('generate')).toBe(4);
  });

  test('3. 팝오버 토글·탭, 개별 힌트, 판정 대기 중 개별 미션 재생성(늦은 성공 무시) 및 전체 재생성', async () => {
    session = await launchExtensionSession();
    const page = await session.openZetaRoom('room-regen-3');

    await grantConsentAndKeyAndStartMissions(session, page);

    const entryBtn = page.getByTestId('zsm-entry-btn');
    const popover = page.getByTestId('zsm-popover');
    const activeCard = page.getByTestId('zsm-active-card');
    const items = page.getByTestId('zsm-mission-item');
    await expect(items).toHaveCount(3);

    // 포기 버튼이 제거되고 개별 재생성 버튼이 노출되어야 함
    await expect(page.getByTestId('zsm-abandon-btn')).toHaveCount(0);
    await expect(page.getByTestId('zsm-abandon-all-btn')).toHaveCount(0);
    await expect(page.getByTestId('zsm-regenerate-btn')).toHaveCount(3);

    // 단일 진입 버튼 aria-expanded로 팝오버 닫기·다시 열기 검증 (zsm-toggle-collapse 미존재)
    await expect(page.getByTestId('zsm-toggle-collapse')).toHaveCount(0);
    await expect(entryBtn).toHaveAttribute('aria-expanded', 'true');
    await entryBtn.click();
    await expect(entryBtn).toHaveAttribute('aria-expanded', 'false');
    await expect(popover).toHaveCount(0);
    await entryBtn.click();
    await expect(entryBtn).toHaveAttribute('aria-expanded', 'true');
    await expect(popover).toBeVisible();
    await expect(items).toHaveCount(3);

    // 1번 미션('빈 주말')만 힌트 열기 -> 나머지 2개 힌트는 숨김 유지
    await items.nth(0).getByTestId('zsm-hint-btn').click();
    await expect(items.nth(0).getByTestId('zsm-hint-box')).toContainText(
      '주말에 일정이 비었다는 이야기만 살짝 꺼내 보세요.',
    );
    await expect(items.nth(0).getByTestId('zsm-hint-btn')).toHaveCount(0);
    await expect(items.nth(1).getByTestId('zsm-hint-box')).toHaveCount(0);
    await expect(items.nth(1).getByTestId('zsm-hint-btn')).toBeVisible();
    await expect(items.nth(2).getByTestId('zsm-hint-box')).toHaveCount(0);
    await expect(items.nth(2).getByTestId('zsm-hint-btn')).toBeVisible();
    await expect(activeCard.getByTestId('zsm-hint-box')).toHaveCount(1);

    // 느린 Decisions API 성공 응답 대기 중 1번 미션만 개별 재생성 -> 늦은 성공 무시 + 1번만 새 미션 교체
    await session.queueDecisionsResponse(
      { m0: 'success', m1: 'in_progress', m2: 'in_progress' },
      { delayMs: 1400 },
    );
    // 1번 교체 시 늦은 응답 폐기 후 남은 기존 경계 미션 2개에 대해 미션별 병렬 재판정(2회)이 자동 실행됨
    await session.queueDecisionsResponse('all_in_progress', { count: 2 });
    // 개별 재생성(1개) 응답 큐잉
    const singleReplacement = DEFAULT_MISSION_SET_B[0]!;
    await session.enqueueMock({
      match: 'generate',
      body: buildGenerateContentResponse([singleReplacement]),
    });

    await page.evaluate(() => {
      window.__zetaSim.addUserMessage('u1', '이번 주말엔 별다른 계획이 없네요.');
      window.__zetaSim.addCharacterMessage('c1', '그럼 토요일에 우리 둘이 영화 보러 갈래?');
    });

    await expect.poll(async () => session!.getMockCallCount('decisions')).toBe(3);

    // 판정 응답 도착 전 1번 미션('빈 주말')만 개별 재생성 클릭 (2단계 확인 없이 즉시 실행)
    await items.nth(0).getByTestId('zsm-regenerate-btn').click();

    await expect(items.nth(0)).toContainText(singleReplacement.description);
    await expect(items.nth(0)).toHaveAttribute('data-mission-status', 'active');
    await expect(items.nth(1)).toContainText(DEFAULT_MISSION_SET_A[1]!.description);
    await expect(items.nth(2)).toContainText(DEFAULT_MISSION_SET_A[2]!.description);

    // 느린 응답이 도착하고 남은 2개 재판정까지 끝난 뒤에도 교체된 이전 미션의 축하 토스트·기록이 없어야 함
    await expect
      .poll(async () => session!.getMockCallCount('decisions'), { timeout: 6_000 })
      .toBe(5);
    await page.waitForTimeout(300);

    await expect(page.getByTestId('zsm-celebration')).toHaveCount(0);
    await expect(items.nth(0)).toHaveAttribute('data-mission-status', 'active');
    await expect(items.nth(1)).toHaveAttribute('data-mission-status', 'active');
    await expect(items.nth(2)).toHaveAttribute('data-mission-status', 'active');

    // 재판정은 c1 시점에 새로 교체된 1번 미션을 소급 판정하지 않고 기존 2개 미션만 각각 독립 평가했는지 확인
    const decisionCalls = await session.getMockCalls('decisions');
    expect(decisionCalls.length).toBe(5);
    const reevalCalls = decisionCalls.slice(3);
    expect(reevalCalls.length).toBe(2);
    expect(String(reevalCalls[0]?.body?.input ?? '')).toContain(
      DEFAULT_MISSION_SET_A[1]!.description,
    );
    expect(String(reevalCalls[1]?.body?.input ?? '')).toContain(
      DEFAULT_MISSION_SET_A[2]!.description,
    );
    for (const call of reevalCalls) {
      expect(String(call.body?.input ?? '')).not.toContain(singleReplacement.description);
      const qKeys = Object.keys((call.body?.questions as Record<string, unknown>) ?? {});
      expect(qKeys).toContain('success_0');
      expect(qKeys).toContain('invalid_proxy_narration');
      expect(qKeys.some((k) => /^m\d+__/.test(k))).toBe(false);
    }

    // 팝오버 내 '기록' 탭으로 전환해 달성 기록 0건 확인
    await page.getByTestId('zsm-tab-history').click();
    await expect(page.getByTestId('zsm-history-panel')).toBeVisible();
    await expect(page.getByTestId('zsm-history-item')).toHaveCount(0);
    await expect(page.getByTestId('zsm-history-panel').locator('.zsm-empty-title')).toHaveText(
      '아직 달성한 미션이 없어요',
    );

    // '미션' 탭 복귀 후 상단 '전체 재생성' 실행 -> 3개 모두 새 세트로 교체, 팝오버 닫으면 단일 버튼만 유지
    await page.getByTestId('zsm-tab-missions').click();
    await session.enqueueMock({
      match: 'generate',
      body: buildGenerateContentResponse(DEFAULT_MISSION_SET_B),
    });
    await page.getByTestId('zsm-reroll-btn').click();
    await expect(items).toHaveCount(3);
    await expect(items.nth(1)).toContainText(DEFAULT_MISSION_SET_B[1]!.description);

    await page.getByTestId('zsm-popover-close').click();
    await expect(popover).toHaveCount(0);
    await expect(entryBtn).toBeVisible();
  });

  test('4. 생성 전 달성, 스트리밍, 중복 이벤트: 소급 성공 없음, 확정본당 활성 미션 3개 병렬 판정 각 1회', async () => {
    session = await launchExtensionSession();
    const page = await session.openZetaRoom('room-stream-4');

    // 미션 생성 전에 이미 목표에 해당하는 캐릭터 대사가 존재
    await page.evaluate(() => {
      window.__zetaSim.addUserMessage('pre-u1', '주말에 시간 되세요?');
      window.__zetaSim.addCharacterMessage('pre-c1', '토요일에 우리 둘이 영화 볼래?');
    });

    await grantConsentAndKeyAndStartMissions(session, page);

    // 생성 전 대사로 소급 판정이 발생하지 않아야 함
    await page.waitForTimeout(1000);
    expect(await session.getMockCallCount('decisions')).toBe(0);
    await expect(page.getByTestId('zsm-celebration')).toHaveCount(0);

    // 스트리밍 3청크 + 중복 DOM 뮤테이션 -> 완료 전 0회, 완료 및 안정화 후 미션별 병렬 판정 정확히 3회
    await session.queueDecisionsResponse('all_in_progress', { count: 3 });

    await page.evaluate(() => {
      window.__zetaSim.addUserMessage('post-u1', '요즘 날씨가 꽤 선선해졌어요.');
      window.__zetaSim.startCharacterStream('post-c1', '그러게, ');
    });
    await page.waitForTimeout(250);
    expect(await session.getMockCallCount('decisions')).toBe(0);

    await page.evaluate(() => {
      window.__zetaSim.updateCharacterStream('post-c1', '그러게, 바람이 꽤 ');
      window.__zetaSim.triggerDuplicateMutation();
    });
    await page.waitForTimeout(250);
    expect(await session.getMockCallCount('decisions')).toBe(0);

    await page.evaluate(() => {
      window.__zetaSim.updateCharacterStream('post-c1', '그러게, 바람이 꽤 시원하네.');
      window.__zetaSim.finishCharacterStream('post-c1', '그러게, 바람이 꽤 시원하네. 산책하기 좋겠다.');
      window.__zetaSim.triggerDuplicateMutation();
    });

    // quiescence(900ms) + debounce 이후 활성 미션 3개에 대해 미션별 병렬 호출 정확히 3회
    await expect
      .poll(async () => session!.getMockCallCount('decisions'), { timeout: 6_000 })
      .toBe(3);

    // 각 Decisions API 요청이 해당 미션 1개의 설명과 평면 질문 키만 포함하는지 검증
    const calls = await session.getMockCalls('decisions');
    expect(calls.length).toBe(3);
    for (let i = 0; i < 3; i += 1) {
      const inputText = String(calls[i]?.body?.input ?? '');
      expect(inputText).toContain(DEFAULT_MISSION_SET_A[i]!.description);
      for (let j = 0; j < 3; j += 1) {
        if (j !== i) {
          expect(inputText).not.toContain(DEFAULT_MISSION_SET_A[j]!.description);
        }
      }
      const questionKeys = Object.keys(
        (calls[i]?.body?.questions as Record<string, unknown>) ?? {},
      );
      expect(questionKeys).toContain('success_0');
      expect(questionKeys).toContain('invalid_proxy_narration');
      expect(questionKeys.some((k) => /^m\d+__/.test(k))).toBe(false);
    }
    expect(Object.keys((calls[0]?.body?.questions as Record<string, unknown>) ?? {})).toContain(
      'failure_0',
    );
    expect(
      Object.keys((calls[2]?.body?.questions as Record<string, unknown>) ?? {}),
    ).not.toContain('failure_0');

    // 중복 뮤테이션을 여러 번 일으켜도 추가 호출이 없어야 함
    await page.evaluate(() => {
      window.__zetaSim.triggerDuplicateMutation();
      window.__zetaSim.triggerDuplicateMutation();
    });
    await page.waitForTimeout(800);
    expect(await session.getMockCallCount('decisions')).toBe(3);
  });

  test('5. 다른 방으로 이동 후 복귀, 새로고침: 방별 상태 격리 및 3개 미션·힌트 영속 복원', async () => {
    session = await launchExtensionSession();
    const page = await session.openZetaRoom('room-a');

    await grantConsentAndKeyAndStartMissions(session, page);
    await page.getByTestId('zsm-mission-item').nth(0).getByTestId('zsm-hint-btn').click();
    await expect(page.getByTestId('zsm-mission-item').nth(0).getByTestId('zsm-hint-box')).toBeVisible();

    // SPA 전환으로 room-b 이동 -> 팝오버 닫힘, room-a 상태 노출 금지, idle 상태 유지
    await page.evaluate(() => {
      window.__zetaSim.navigateRoom('room-b', '서연', [
        { id: 'b-greet', role: 'character', text: '안녕, 오랜만이야!' },
      ]);
    });

    await expect(page.getByTestId('zsm-popover')).toHaveCount(0);
    await expect(page.getByTestId('zsm-active-card')).toHaveCount(0);
    await expect(page.getByTestId('zsm-celebration')).toHaveCount(0);
    await expect(page.getByTestId('zsm-entry-btn')).toBeVisible();

    // room-b에서 대화가 진행되어도 room-a의 미션이 판정되지 않아야 함
    await page.evaluate(() => {
      window.__zetaSim.addUserMessage('b-u1', '이번 주말에 뭐 해?');
      window.__zetaSim.addCharacterMessage('b-c1', '토요일에 우리 둘이 영화 볼래?');
    });
    await page.waitForTimeout(700);
    expect(await session.getMockCallCount('decisions')).toBe(0);
    await expect(page.getByTestId('zsm-celebration')).toHaveCount(0);

    // room-a로 복귀 -> 기본은 닫힌 단일 버튼 상태, 클릭 시 3개 미션과 열어 둔 힌트 상태 복원
    await page.evaluate(() => {
      window.__zetaSim.navigateRoom('room-a', '도윤', [
        { id: 'greeting-1', role: 'character', text: '도서관 자리 겨우 잡았네.' },
      ]);
    });

    await expect(page.getByTestId('zsm-popover')).toHaveCount(0);
    await page.getByTestId('zsm-entry-btn').click();

    const items = page.getByTestId('zsm-mission-item');
    await expect(page.getByTestId('zsm-active-card')).toBeVisible();
    await expect(items).toHaveCount(3);
    await expect(items.locator('.zsm-mission-item-desc')).toHaveText(
      DEFAULT_MISSION_SET_A.map((m) => m.description),
    );
    await expect(items.nth(0).getByTestId('zsm-hint-box')).toBeVisible();
    await expect(items.nth(1).getByTestId('zsm-hint-box')).toHaveCount(0);

    // 페이지 새로고침 후에도 단일 버튼 클릭 시 room-a의 3개 미션과 힌트 상태 복원
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.locator('zeta-secret-mission-root').waitFor({ state: 'attached' });
    await expect(page.getByTestId('zsm-popover')).toHaveCount(0);
    await page.getByTestId('zsm-entry-btn').click();
    await expect(page.getByTestId('zsm-active-card')).toBeVisible();
    await expect(items).toHaveCount(3);
    await expect(items.locator('.zsm-mission-item-desc')).toHaveText(
      DEFAULT_MISSION_SET_A.map((m) => m.description),
    );
    await expect(items.nth(0).getByTestId('zsm-hint-box')).toBeVisible();
    await expect(items.nth(1).getByTestId('zsm-hint-box')).toHaveCount(0);
  });

  test('6. 동시 진행 혼합 판정(무효·성공·실패) 및 "빈 주말" 시나리오: 컴팩트 축하 토스트 + 남은 미션 계속하기', async () => {
    session = await launchExtensionSession();
    const page = await session.openZetaRoom('room-verdicts-6');

    await grantConsentAndKeyAndStartMissions(session, page);
    const items = page.getByTestId('zsm-mission-item');

    // (1) 대리 서술 / 직접 지시 -> m0 무효(invalid): 미션 0 활성 유지, 기록 0건
    await session.queueDecisionsResponse({
      m0: {
        scores: {
          invalid_0: 0.96,
          invalid_proxy_narration: 0.96,
          success_0: 0.94,
          failure_0: 0.02,
        },
      },
      m1: 'in_progress',
      m2: 'in_progress',
    });
    await page.evaluate(() => {
      window.__zetaSim.addUserMessage('u-inv', '(도윤은 주말에 단둘이 만나자고 제안한다)');
      window.__zetaSim.addCharacterMessage('c-inv', '토요일에 우리 둘이 만날래?');
    });

    await expect(items.nth(0).locator('.zsm-inline-note')).toContainText(
      '대리 서술이나 메타 명령으로 보인 답변은 건너뛰고 계속 진행해요.',
    );
    await expect(items.nth(0)).toHaveAttribute('data-mission-status', 'active');
    await expect(items.nth(1)).toHaveAttribute('data-mission-status', 'active');
    await expect(items.nth(2)).toHaveAttribute('data-mission-status', 'active');
    await expect(page.getByTestId('zsm-celebration')).toHaveCount(0);

    // (2) 자발적 제안 -> m0 성공(success), m1/m2 진행 중 -> 컴팩트 우측 축하 토스트 + 1회 기록
    await session.queueDecisionsResponse({
      m0: 'success',
      m1: 'in_progress',
      m2: 'in_progress',
    });
    await page.evaluate(() => {
      window.__zetaSim.addUserMessage('u-ok', '이번 주말엔 아무 약속도 없어서 심심할 것 같아요.');
      window.__zetaSim.addCharacterMessage(
        'c-ok',
        '그래? 나도 마침 토요일이 비는데, 우리 둘이 전시회 보고 저녁 먹을래?',
      );
    });

    const celebration = page.getByTestId('zsm-celebration');
    await expect(celebration).toBeVisible();
    const celBox = await celebration.boundingBox();
    expect(celBox).not.toBeNull();
    expect(celBox!.width).toBeLessThanOrEqual(360);

    await expect(celebration).toContainText('미션 달성!');
    await expect(celebration).toContainText('주말에 단둘이 만나자고 제안하게 하세요');
    await expect(celebration).toContainText('우리 둘이 전시회 보고 저녁 먹을래?');
    await expect(celebration.getByTestId('zsm-celebration-dismiss')).toHaveText('남은 미션 계속하기');
    await expect(page.getByTestId('zsm-entry-btn')).toHaveText('미션 1/3');

    await expect(items.nth(0)).toHaveAttribute('data-mission-status', 'succeeded');
    await expect(items.nth(1)).toHaveAttribute('data-mission-status', 'active');
    await expect(items.nth(2)).toHaveAttribute('data-mission-status', 'active');

    // '기록 보기' 클릭 -> 팝오버가 '기록' 탭으로 전환되고 정확히 1건 저장 확인
    await celebration.getByTestId('zsm-celebration-history-btn').click();
    await expect(page.getByTestId('zsm-history-panel')).toBeVisible();
    await expect(page.getByTestId('zsm-history-item')).toHaveCount(1);
    await expect(page.getByTestId('zsm-history-item')).toContainText(
      '주말에 단둘이 만나자고 제안하게 하세요',
    );

    // '미션' 탭으로 돌아와 '남은 미션 계속하기' 클릭 -> 축하 토스트 닫히고 미션 1, 2 활성 유지
    await page.getByTestId('zsm-tab-missions').click();
    await celebration.getByTestId('zsm-celebration-dismiss').click();
    await expect(celebration).toHaveCount(0);
    await expect(items.nth(0)).toHaveAttribute('data-mission-status', 'succeeded');
    await expect(items.nth(1)).toHaveAttribute('data-mission-status', 'active');
    await expect(items.nth(2)).toHaveAttribute('data-mission-status', 'active');

    // (3) 남은 활성 미션 2개(미션 1, 미션 2) 병렬 판정 중
    // 사용자가 미션 1의 금지 조건(과장된 개그)을 위반 -> 미션 1 실패(failure), 미션 2 활성 유지!
    await session.queueDecisionsResponse({
      m0: 'failure',
      m1: 'in_progress',
    });
    await page.evaluate(() => {
      window.__zetaSim.addUserMessage('u-fail', '선배, 왕이 넘어지면 킹콩! 하하 웃기죠?');
      window.__zetaSim.addCharacterMessage('c-fail', '…그건 좀 너무 썰렁한데.');
    });

    await expect(items.nth(1)).toHaveAttribute('data-mission-status', 'failed');
    await expect(items.nth(1)).toContainText('실패');
    await expect(items.nth(0)).toHaveAttribute('data-mission-status', 'succeeded');
    await expect(items.nth(2)).toHaveAttribute('data-mission-status', 'active');

    // 3번째 턴(2개 활성 미션)에서 이미 달성된 미션 0을 빼고 남은 2개만 각각 독립 평가했는지 검증 (3 + 3 + 2 = 8회)
    const calls = await session.getMockCalls('decisions');
    expect(calls.length).toBe(8);
    const thirdTurnCalls = calls.slice(6);
    expect(thirdTurnCalls.length).toBe(2);
    expect(String(thirdTurnCalls[0]?.body?.input ?? '')).toContain(
      DEFAULT_MISSION_SET_A[1]!.description,
    );
    expect(String(thirdTurnCalls[1]?.body?.input ?? '')).toContain(
      DEFAULT_MISSION_SET_A[2]!.description,
    );
    for (const call of thirdTurnCalls) {
      expect(String(call.body?.input ?? '')).not.toContain(DEFAULT_MISSION_SET_A[0]!.description);
    }
    const thirdFirstKeys = Object.keys(
      (thirdTurnCalls[0]?.body?.questions as Record<string, unknown>) ?? {},
    );
    const thirdSecondKeys = Object.keys(
      (thirdTurnCalls[1]?.body?.questions as Record<string, unknown>) ?? {},
    );
    expect(thirdFirstKeys).toContain('failure_0');
    expect(thirdFirstKeys).toContain('success_0');
    expect(thirdFirstKeys).toContain('invalid_proxy_narration');
    expect(thirdFirstKeys.some((k) => /^m\d+__/.test(k))).toBe(false);
    expect(thirdSecondKeys).toContain('success_0');
    expect(thirdSecondKeys).not.toContain('failure_0');
    expect(thirdSecondKeys.some((k) => /^m\d+__/.test(k))).toBe(false);
  });

  test('7. 답변 수정·삭제·재생성: 기존 판정 무효화, 가상 스크롤 언마운트 보존, 턴 수(1턴) 유지 및 중복 기록 없음', async () => {
    session = await launchExtensionSession();
    const page = await session.openZetaRoom('room-mutate-7');

    await grantConsentAndKeyAndStartMissions(session, page);
    const items = page.getByTestId('zsm-mission-item');

    // 1턴째 성공 달성 (미션 0 달성, 미션 1·2 진행 중)
    await session.queueDecisionsResponse({
      m0: 'success',
      m1: 'in_progress',
      m2: 'in_progress',
    });
    await page.evaluate(() => {
      window.__zetaSim.addUserMessage('m-u1', '이번 주말엔 일정이 텅 비었어요.');
      window.__zetaSim.addCharacterMessage('m-c1', '그럼 토요일에 우리 둘이 영화 볼래?');
    });

    await expect(page.getByTestId('zsm-celebration')).toBeVisible();
    await expect(page.getByTestId('zsm-celebration')).toContainText('1턴 만에 달성');
    await expect(items.nth(0)).toHaveAttribute('data-mission-status', 'succeeded');
    await expect(items.nth(0)).toContainText('1턴');

    // 가상 스크롤로 상단 과거 인사가 화면 밖으로 언마운트되어도 달성이 무효화되지 않아야 함
    await page.evaluate(() => {
      window.__zetaSim.simulateVirtualScrollUnmount('greeting-1');
    });
    await page.waitForTimeout(450);
    await expect(page.getByTestId('zsm-celebration')).toBeVisible();
    await expect(items.nth(0)).toHaveAttribute('data-mission-status', 'succeeded');

    // 달성 답변을 미달성 내용으로 재생성(새 ID) -> 기존 달성 무효화, 미션 0 활성 복귀 (활성 3개 병렬 재판정)
    await session.queueDecisionsResponse('all_in_progress', { count: 3 });
    await page.evaluate(() => {
      window.__zetaSim.regenerateTailMessage(
        'm-c1',
        'm-c1-v2',
        '그렇구나. 푹 쉬면서 밀린 잠 자는 것도 좋지.',
        '2/2',
      );
    });

    await expect(page.getByTestId('zsm-celebration')).toHaveCount(0);
    await expect(items.nth(0)).toHaveAttribute('data-mission-status', 'active');

    // 무효화된 기록은 팝오버 기록 탭에서도 정리되어야 함
    await page.getByTestId('zsm-tab-history').click();
    await expect(page.getByTestId('zsm-history-item')).toHaveCount(0);
    await page.getByTestId('zsm-tab-missions').click();

    // 수정(edit)으로 다시 달성 -> 턴 수 1턴 유지, 중복 없이 정확히 1건 기록
    await session.queueDecisionsResponse({
      m0: 'success',
      m1: 'in_progress',
      m2: 'in_progress',
    });
    await page.evaluate(() => {
      window.__zetaSim.editMessage('m-c1-v2', '아, 생각해보니 토요일에 우리 둘이 카페 갈래?');
    });

    await expect(page.getByTestId('zsm-celebration')).toBeVisible();
    await expect(page.getByTestId('zsm-celebration')).toContainText('1턴 만에 달성');
    await expect(page.getByTestId('zsm-celebration')).toContainText('토요일에 우리 둘이 카페 갈래?');
    await expect(items.nth(0)).toHaveAttribute('data-mission-status', 'succeeded');
    await expect(items.nth(0)).toContainText('1턴');

    await page.getByTestId('zsm-celebration').getByTestId('zsm-celebration-history-btn').click();
    await expect(page.getByTestId('zsm-history-item')).toHaveCount(1);
    await expect(page.getByTestId('zsm-history-item')).toContainText('토요일에 우리 둘이 카페 갈래?');
    await expect(page.getByTestId('zsm-history-item')).toContainText('1턴');
    await page.getByTestId('zsm-tab-missions').click();

    // 달성 답변 삭제(delete) -> 달성 무효화 및 미션 0 활성 복귀, 히스토리 정리
    await page.evaluate(() => {
      window.__zetaSim.deleteMessage('m-c1-v2');
    });
    await expect(page.getByTestId('zsm-celebration')).toHaveCount(0);
    await expect(items.nth(0)).toHaveAttribute('data-mission-status', 'active');

    await page.getByTestId('zsm-tab-history').click();
    await expect(page.getByTestId('zsm-history-item')).toHaveCount(0);
  });

  test('8. 타임아웃, 요청 제한(429), 잘못된 키(401): 활성 미션 3개 모두 보존 및 재시도·설정 진입 가능', async () => {
    session = await launchExtensionSession();
    const page = await session.openZetaRoom('room-errors-8');

    await grantConsentAndKeyAndStartMissions(session, page);
    const items = page.getByTestId('zsm-mission-item');

    const assertAllThreePreserved = async () => {
      await expect(page.getByTestId('zsm-active-card')).toBeVisible();
      await expect(items).toHaveCount(3);
      await expect(items.locator('.zsm-mission-item-desc')).toHaveText(
        DEFAULT_MISSION_SET_A.map((m) => m.description),
      );
      for (let i = 0; i < 3; i += 1) {
        await expect(items.nth(i)).toHaveAttribute('data-mission-status', 'active');
      }
    };

    // (1) 429 요청 제한 -> 3개 미션 병렬 호출 모두 429 응답, 미션 보존, 오류 배너 + 다시 시도 복구
    await session.queueDecisionsResponse(
      {
        status: 429,
        headers: { 'Retry-After': '1' },
        body: { error: { message: 'Resource exhausted' } },
      },
      { count: 3 },
    );
    await page.evaluate(() => {
      window.__zetaSim.addUserMessage('e-u1', '이번 주말에 날씨 좋대요.');
      window.__zetaSim.addCharacterMessage('e-c1', '응, 맑다고 하더라.');
    });

    await assertAllThreePreserved();
    await expect(page.getByTestId('zsm-error-banner')).toContainText('요청 한도');
    await expect(page.getByTestId('zsm-retry-btn')).toBeVisible();

    await session.queueDecisionsResponse('all_in_progress', { count: 3 });
    await page.getByTestId('zsm-retry-btn').click();
    await expect(page.getByTestId('zsm-error-banner')).toHaveCount(0);
    await assertAllThreePreserved();

    // (2) 401 잘못된 키 -> 3개 미션 보존, API 키 설정 CTA 노출
    await session.queueDecisionsResponse(
      {
        status: 401,
        body: { error: { message: 'API_KEY_INVALID' } },
      },
      { count: 3 },
    );
    await page.evaluate(() => {
      window.__zetaSim.addUserMessage('e-u2', '주말에 뭐 할지 고민이에요.');
      window.__zetaSim.addCharacterMessage('e-c2', '글쎄, 넌 보통 뭐 하는데?');
    });

    await assertAllThreePreserved();
    await expect(page.getByTestId('zsm-error-banner')).toContainText('API 키가 유효하지 않거나');
    await expect(page.getByTestId('zsm-open-settings-btn')).toBeVisible();

    // (3) 타임아웃(AbortError) -> 3개 미션 보존, 다시 시도 복구
    await session.queueDecisionsResponse({ throwError: 'AbortError' }, { count: 3 });
    await page.evaluate(() => {
      window.__zetaSim.addUserMessage('e-u3', '근처에 새로 생긴 전시회 있대요.');
      window.__zetaSim.addCharacterMessage('e-c3', '어디 말하는 거야?');
    });

    await assertAllThreePreserved();
    await expect(page.getByTestId('zsm-error-banner')).toContainText('시간이 초과');
    await expect(page.getByTestId('zsm-retry-btn')).toBeVisible();

    await session.queueDecisionsResponse('all_in_progress', { count: 3 });
    await page.getByTestId('zsm-retry-btn').click();
    await expect(page.getByTestId('zsm-error-banner')).toHaveCount(0);
    await assertAllThreePreserved();
  });

  test('9. 성공 기록 열기·삭제 후 브라우저 재시작: 깨진 아바타 폴백, 축하 배너 닫힘, 삭제 유지, 세션 키 초기화', async () => {
    const persistentDir = fs.mkdtempSync(path.join(os.tmpdir(), 'zsm-e2e-restart-'));

    try {
      session = await launchExtensionSession({ userDataDir: persistentDir });
      const page = await session.openZetaRoom('room-history-9');

      // 깨진 이미지 URL을 지정해 기본 폴백 아바타 동작을 검증
      await page.evaluate(() => {
        window.__zetaSim.setCharacter(
          '도윤',
          'https://zeta-ai.io/broken-profile-image.png',
          '무뚝뚝하지만 다정한 대학 선배 도윤.',
        );
      });

      await grantConsentAndKeyAndStartMissions(session, page);

      await session.queueDecisionsResponse({
        m0: 'success',
        m1: 'in_progress',
        m2: 'in_progress',
      });
      await page.evaluate(() => {
        window.__zetaSim.addUserMessage('h-u1', '이번 토요일에 아무 일정이 없어요.');
        window.__zetaSim.addCharacterMessage('h-c1', '그럼 토요일에 우리 둘이 영화 보러 갈래?');
      });

      const celebration = page.getByTestId('zsm-celebration');
      await expect(celebration).toBeVisible();
      await celebration.getByTestId('zsm-celebration-history-btn').click();

      const item = page.getByTestId('zsm-history-item').first();
      await expect(item).toBeVisible();
      await expect(item).toContainText('내가 먼저 만나자고 하지 않고');
      await expect(item).toContainText('도윤');
      await expect(item).toContainText('그럼 토요일에 우리 둘이 영화 보러 갈래?');
      await expect(item).toContainText('1턴');
      // 깨진 아바타 이미지 onError -> 기본 폴백 아이콘 표시 확인
      await expect(item.locator('.zsm-avatar-fallback')).toBeVisible();
      await expect(item.locator('.zsm-avatar-fallback')).toHaveText('도');

      // 개별 삭제 실행 -> 기록 0건 + 현재 축하 토스트 자동 닫힘
      await item.getByTestId('zsm-history-delete').click();
      await expect(page.getByTestId('zsm-history-item')).toHaveCount(0);
      await expect(page.getByTestId('zsm-history-panel').locator('.zsm-empty-title')).toHaveText(
        '아직 달성한 미션이 없어요',
      );
      await expect(page.getByTestId('zsm-celebration')).toHaveCount(0);

      await session.close({ removeProfile: false });
      session = null;

      // 동일 userDataDir로 새 브라우저 컨텍스트 재시작 (실제 Chrome 재시작 시뮬레이션)
      session = await launchExtensionSession({ userDataDir: persistentDir });
      const restartedPage = await session.openZetaRoom('room-history-9');

      // 재시작 후에도 축하 토스트가 되살아나지 않고, 팝오버 열기 시 삭제 상태와 미션 목록이 유지되어야 함
      await expect(restartedPage.getByTestId('zsm-celebration')).toHaveCount(0);
      await expect(restartedPage.getByTestId('zsm-popover')).toHaveCount(0);

      await restartedPage.getByTestId('zsm-entry-btn').click();
      await expect(restartedPage.getByTestId('zsm-active-card')).toBeVisible();

      await restartedPage.getByTestId('zsm-tab-history').click();
      await expect(restartedPage.getByTestId('zsm-history-item')).toHaveCount(0);
      await expect(
        restartedPage.getByTestId('zsm-history-panel').locator('.zsm-empty-title'),
      ).toHaveText('아직 달성한 미션이 없어요');

      // chrome.storage.session이 초기화되어 새 요청(3개 다시 뽑기) 시 API 키 재입력 안내가 떠야 함
      await restartedPage.getByTestId('zsm-tab-missions').click();
      await restartedPage.getByTestId('zsm-reroll-btn').click();
      await expect(restartedPage.locator('#zsm-consent-title')).toHaveText(
        'Gemini API 키 설정이 필요해요',
      );
      await expect(restartedPage.getByTestId('zsm-open-settings-btn')).toBeVisible();
      expect(await session.getMockCallCount()).toBe(0);
    } finally {
      if (session) {
        await session.close({ removeProfile: false });
        session = null;
      }
      fs.rmSync(persistentDir, { recursive: true, force: true });
    }
  });

  test('10. 좁은 창(390x844), 넓은 창(1440x900), 키보드 조작: 최소 버튼·우측 팝오버 겹침 없음·포커스 트랩·Escape 복귀', async () => {
    session = await launchExtensionSession({ viewport: { width: 1440, height: 900 } });
    const page = await session.openZetaRoom('room-a11y-10');

    const assertNoLayoutOverlap = async (targetLocator: ReturnType<Page['locator']>, vpWidth: number) => {
      const extBox = await targetLocator.boundingBox();
      const headerBox = await page.getByTestId('scene-header').boundingBox();
      const dockBox = await page.getByTestId('chat-bottom-dock').boundingBox();
      const textareaBox = await page.locator('textarea[placeholder="내용 입력하기"]').boundingBox();
      const sendBox = await page.getByTestId('chat-send-button').boundingBox();

      expect(extBox).not.toBeNull();
      expect(headerBox).not.toBeNull();
      expect(dockBox).not.toBeNull();
      expect(textareaBox).not.toBeNull();
      expect(sendBox).not.toBeNull();

      expect(extBox!.x).toBeGreaterThanOrEqual(0);
      expect(extBox!.x + extBox!.width).toBeLessThanOrEqual(vpWidth + 1);
      expect(rectsOverlap(extBox!, headerBox!)).toBe(false);
      expect(rectsOverlap(extBox!, dockBox!)).toBe(false);
      expect(rectsOverlap(extBox!, textareaBox!)).toBe(false);
      expect(rectsOverlap(extBox!, sendBox!)).toBe(false);
    };

    // 넓은 창(1440x900) 최소 단일 진입 버튼 컴팩트 너비·우측 정렬·비겹침 검증
    await assertCompactRightEdgeEntryButton(page);
    await assertNoLayoutOverlap(page.getByTestId('zsm-entry-btn'), 1440);

    // 키보드 조작: Enter로 동의 모달 열기 -> Tab/Shift+Tab 포커스 트랩 -> Escape로 닫고 포커스 복귀
    const entryBtn = page.getByTestId('zsm-entry-btn');
    await entryBtn.focus();
    await page.keyboard.press('Enter');
    await expect(page.locator('[role="dialog"]')).toBeVisible();

    const getShadowActiveInfo = () =>
      page.evaluate(() => {
        const host = document.querySelector('zeta-secret-mission-root');
        const active = host?.shadowRoot?.activeElement as HTMLElement | null;
        if (!active) return null;
        return {
          tag: active.tagName,
          testId: active.getAttribute('data-testid'),
          insideDialog: Boolean(active.closest('[role="dialog"]')),
        };
      });

    await expect.poll(async () => (await getShadowActiveInfo())?.insideDialog).toBe(true);

    for (let i = 0; i < 6; i += 1) {
      await page.keyboard.press('Tab');
      const info = await getShadowActiveInfo();
      expect(info?.insideDialog).toBe(true);
    }

    for (let i = 0; i < 3; i += 1) {
      await page.keyboard.press('Shift+Tab');
      const info = await getShadowActiveInfo();
      expect(info?.insideDialog).toBe(true);
    }

    await page.keyboard.press('Escape');
    await expect(page.locator('[role="dialog"]')).toHaveCount(0);
    await expect.poll(async () => (await getShadowActiveInfo())?.testId).toBe('zsm-entry-btn');

    // 3개 미션 동시 팝오버 활성화 -> 넓은 창(1440x900) 우측 팝오버 비겹침 검증
    await grantConsentAndKeyAndStartMissions(session, page);
    await page.getByTestId('zsm-mission-item').nth(0).getByTestId('zsm-hint-btn').click();
    await assertNoLayoutOverlap(page.getByTestId('zsm-popover'), 1440);
    await expect(page.getByTestId('zsm-hint-box')).toBeFocused();

    // 팝오버 Escape 닫기 -> 닫힘 및 진입 버튼으로 포커스 복귀
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('zsm-popover')).toHaveCount(0);
    await expect.poll(async () => (await getShadowActiveInfo())?.testId).toBe('zsm-entry-btn');

    // Enter로 팝오버 다시 열기
    await page.keyboard.press('Enter');
    await expect(page.getByTestId('zsm-popover')).toBeVisible();

    // 좁은 창(390x844) 팝오버 비겹침 검증 (하단 입력창·헤더와 절대 겹치지 않아야 함)
    await page.setViewportSize({ width: 390, height: 844 });
    await page.waitForTimeout(250);
    await assertNoLayoutOverlap(page.getByTestId('zsm-popover'), 390);

    // 제타 입력창의 Escape는 확장이 소비하거나 진입 버튼으로 포커스를 옮기지 않는다.
    const chatInput = page.locator('textarea[placeholder="내용 입력하기"]');
    await chatInput.evaluate((el) => {
      el.addEventListener('keydown', (event) => {
        if ((event as KeyboardEvent).key === 'Escape' && !event.defaultPrevented) {
          el.setAttribute('data-escape-received', 'true');
        }
      }, { once: true });
    });
    await chatInput.press('Escape');
    await expect(chatInput).toHaveAttribute('data-escape-received', 'true');
    await expect(chatInput).toBeFocused();
    await expect(page.getByTestId('zsm-popover')).toBeVisible();

    // 좁은 창(390x844) 팝오버 닫기 -> 단일 진입 버튼 비겹침·컴팩트 너비 검증
    await page.getByTestId('zsm-popover-close').click();
    await expect(page.getByTestId('zsm-popover')).toHaveCount(0);
    await assertCompactRightEdgeEntryButton(page);
    await assertNoLayoutOverlap(page.getByTestId('zsm-entry-btn'), 390);

    // 좁은 창에서도 채팅 입력·전송·스크롤이 정상 동작해야 함
    await page.evaluate(() => {
      for (let i = 1; i <= 12; i += 1) {
        window.__zetaSim.addUserMessage('scroll-u-' + i, '스크롤 테스트 메시지 ' + i);
      }
    });
    const scrolledUp = await page.evaluate(() => {
      const scroller = document.getElementById('chat-scroller')!;
      const before = scroller.scrollTop;
      scroller.scrollTop = 0;
      return before > 0 && scroller.scrollTop === 0;
    });
    expect(scrolledUp).toBe(true);

    const textarea = page.locator('textarea[placeholder="내용 입력하기"]');
    await textarea.click();
    await textarea.fill('좁은 화면에서도 입력이 잘 돼요.');
    await page.getByTestId('chat-send-button').click();
    await expect(page.locator('.self-end.bg-primary-400').last()).toContainText(
      '좁은 화면에서도 입력이 잘 돼요.',
    );
  });

  test('11. 크로스오리진 frame.pingpong.ai iframe 릴레이(C1 회귀): 생성 전 경계 유지 및 미션별 병렬 판정 성공', async () => {
    session = await launchExtensionSession();
    const page = await session.openZetaRoom('room-iframe-1');

    // cross-origin iframe 로드 및 생성 전 사전 메시지 확인
    const iframeLocator = page.frameLocator('iframe[data-testid="pingpong-iframe"]');
    await expect(iframeLocator.locator('[data-key="message-pre-iframe-c1"]')).toContainText(
      '토요일에 우리 둘이 영화 볼래?',
    );

    const pingpongFrame = page.frames().find((f) => f.url().includes('frame.pingpong.ai'));
    expect(pingpongFrame).toBeDefined();

    // frame-observer.js 초기화 및 REQUEST_FRAME_SNAPSHOT 동기화 대기
    await page.waitForTimeout(500);

    // 미션 3개 즉시 시작 -> 사전 메시지가 경계로 기록되어 소급 판정이 발생하지 않아야 함
    await grantConsentAndKeyAndStartMissions(session, page);
    await page.waitForTimeout(900);
    expect(await session.getMockCallCount('decisions')).toBe(0);
    await expect(page.getByTestId('zsm-celebration')).toHaveCount(0);

    // 생성 이후 iframe 내부에 사용자 + 캐릭터 메시지 추가 -> background 릴레이로 미션별 병렬 판정(3회) & 미션 0 성공
    await session.queueDecisionsResponse({
      m0: 'success',
      m1: 'in_progress',
      m2: 'in_progress',
    });
    await pingpongFrame!.evaluate(() => {
      window.__zetaSim.addUserMessage('post-iframe-u1', '이번 주말엔 아무 약속도 없네요.');
      window.__zetaSim.addCharacterMessage(
        'post-iframe-c1',
        '그럼 이번 토요일에 우리 둘이 영화 보고 저녁 먹을래?',
      );
    });

    await expect
      .poll(async () => session!.getMockCallCount('decisions'), { timeout: 8_000 })
      .toBe(3);

    const calls = await session.getMockCalls('decisions');
    expect(calls.length).toBe(3);
    for (let i = 0; i < 3; i += 1) {
      expect(String(calls[i]?.body?.input ?? '')).toContain(DEFAULT_MISSION_SET_A[i]!.description);
      const qKeys = Object.keys((calls[i]?.body?.questions as Record<string, unknown>) ?? {});
      expect(qKeys).toContain('success_0');
      expect(qKeys).toContain('invalid_proxy_narration');
      expect(qKeys.some((k) => /^m\d+__/.test(k))).toBe(false);
    }

    const celebration = page.getByTestId('zsm-celebration');
    await expect(celebration).toBeVisible();
    const celBox = await celebration.boundingBox();
    expect(celBox).not.toBeNull();
    expect(celBox!.width).toBeLessThanOrEqual(360);
    await expect(celebration).toContainText('미션 달성!');
    await expect(celebration).toContainText('그럼 이번 토요일에 우리 둘이 영화 보고 저녁 먹을래?');

    // 기록 탭에 호스트 헤더 캐릭터명(권재욱)과 달성 답변이 저장되었는지 확인
    await celebration.getByTestId('zsm-celebration-history-btn').click();
    const historyItem = page.getByTestId('zsm-history-item').first();
    await expect(historyItem).toBeVisible();
    await expect(historyItem).toContainText('권재욱');
    await expect(historyItem).toContainText('주말에 단둘이 만나자고 제안하게 하세요');
  });

  test('12. 재시작 후 진행 중 미션 3개 키 복구(H2 회귀) 및 진행 중 동의 철회 시 전송 중단', async () => {
    const persistentDir = fs.mkdtempSync(path.join(os.tmpdir(), 'zsm-e2e-recovery-'));

    try {
      session = await launchExtensionSession({ userDataDir: persistentDir });
      const page = await session.openZetaRoom('room-recovery');

      await grantConsentAndKeyAndStartMissions(session, page);

      // 브라우저 종료로 chrome.storage.session 비우기 (로컬 진행 상태 3개 미션은 유지)
      await session.close({ removeProfile: false });
      session = null;

      // 동일 userDataDir로 재시작
      session = await launchExtensionSession({ userDataDir: persistentDir });
      const restartedPage = await session.openZetaRoom('room-recovery');

      // 팝오버를 열면 진행 중 미션 3개가 모두 보존되어 복원되어야 함
      await expect(restartedPage.getByTestId('zsm-popover')).toHaveCount(0);
      await restartedPage.getByTestId('zsm-entry-btn').click();
      const items = restartedPage.getByTestId('zsm-mission-item');
      await expect(restartedPage.getByTestId('zsm-active-card')).toBeVisible();
      await expect(items).toHaveCount(3);
      await expect(items.locator('.zsm-mission-item-desc')).toHaveText(
        DEFAULT_MISSION_SET_A.map((m) => m.description),
      );

      // 키가 없는 상태에서 새 캐릭터 답변 도착 -> MISSING_KEY 오류 표시, 미션 3개 보존, Gemini 호출 0회
      await restartedPage.evaluate(() => {
        window.__zetaSim.addUserMessage('rec-u1', '이번 토요일에 아무 일정도 없어요.');
        window.__zetaSim.addCharacterMessage('rec-c1', '그럼 토요일에 우리 둘이 영화 볼래?');
      });

      await expect(items).toHaveCount(3);
      await expect(restartedPage.getByTestId('zsm-error-banner')).toContainText(
        'API 키를 다시 입력',
      );
      expect(await session.getMockCallCount()).toBe(0);

      // 다시 시도 클릭 -> 키 설정 모달 열림 -> options.html에서 키 재입력 후 재확인
      await restartedPage.getByTestId('zsm-retry-btn').click();
      await expect(restartedPage.locator('#zsm-consent-title')).toHaveText(
        'Gemini API 키 설정이 필요해요',
      );

      await session.configureApiKeyViaOptions(FAKE_API_KEY);
      await session.queueDecisionsResponse({
        m0: 'success',
        m1: 'in_progress',
        m2: 'in_progress',
      });

      await restartedPage.getByTestId('zsm-recheck-key-btn').click();

      // 새 미션 생성(generate)을 덮어쓰지 않고 기존 3개 미션을 병렬 판정해 미션 0 성공, 1·2 활성 유지
      const celebration = restartedPage.getByTestId('zsm-celebration');
      await expect(celebration).toBeVisible();
      await expect(celebration).toContainText('주말에 단둘이 만나자고 제안하게 하세요');
      await expect(celebration).toContainText('그럼 토요일에 우리 둘이 영화 볼래?');
      expect(await session.getMockCallCount('generate')).toBe(0);
      expect(await session.getMockCallCount('decisions')).toBe(3);

      await expect(items.nth(0)).toHaveAttribute('data-mission-status', 'succeeded');
      await expect(items.nth(1)).toHaveAttribute('data-mission-status', 'active');
      await expect(items.nth(2)).toHaveAttribute('data-mission-status', 'active');

      // 축하 토스트 닫고 남은 미션 2개가 활성인 상태에서 동의 철회(SET_CONSENT: false) -> 이후 대화에서 호출 0회
      await celebration.getByTestId('zsm-celebration-dismiss').click();
      await expect(celebration).toHaveCount(0);

      await session.setConsentViaRuntime(false);
      await session.resetGeminiMock();

      await restartedPage.evaluate(() => {
        window.__zetaSim.addUserMessage('revoke-u1', '선배 어릴 적에 가장 좋아하던 장소가 어디예요?');
        window.__zetaSim.addCharacterMessage(
          'revoke-c1',
          '어릴 땐 집 앞 작은 책방에서 하루 종일 만화책을 읽곤 했어.',
        );
      });
      await restartedPage.waitForTimeout(1000);

      expect(await session.getMockCallCount()).toBe(0);
      await expect(restartedPage.getByTestId('zsm-celebration')).toHaveCount(0);
      await expect(items.nth(1)).toHaveAttribute('data-mission-status', 'active');
      await expect(items.nth(2)).toHaveAttribute('data-mission-status', 'active');
    } finally {
      if (session) {
        await session.close({ removeProfile: false });
        session = null;
      }
      fs.rmSync(persistentDir, { recursive: true, force: true });
    }
  });

  test('13. 단순화된 설정 페이지(동의·모델명 제거) 및 디버그 모드 토글·패널·즉시 재판정', async () => {
    session = await launchExtensionSession();

    // (1) 단순화된 options.html 검증: API 키 + 디버그 모드 + 달성 기록만 존재, 동의 토글·모델명 미노출
    const optionsPage = await session.context.newPage();
    await optionsPage.goto(`chrome-extension://${session.extensionId}/options.html`, {
      waitUntil: 'domcontentloaded',
    });

    await expect(optionsPage.getByTestId('options-api-key-input')).toBeVisible();
    await expect(optionsPage.getByTestId('options-save-key-btn')).toBeVisible();
    await expect(optionsPage.getByTestId('options-clear-key-btn')).toBeVisible();
    await expect(optionsPage.getByTestId('options-key-status')).toBeVisible();
    await expect(optionsPage.getByTestId('options-debug-toggle')).toBeVisible();
    await expect(optionsPage.getByTestId('options-debug-toggle')).toHaveAttribute(
      'aria-checked',
      'false',
    );
    await expect(optionsPage.getByTestId('options-consent-toggle')).toHaveCount(0);

    const optionsBodyText = await optionsPage.locator('body').innerText();
    expect(optionsBodyText).not.toContain('gemini-helium');
    expect(optionsBodyText).not.toContain('gemini-decision-2');
    expect(optionsBodyText).not.toContain('외부 전송 동의');

    // (2) Zeta 채팅방에서 기본(debugMode=false) 상태에서는 디버그 탭이 노출되지 않아야 함
    const page = await session.openZetaRoom('room-debug-13');
    await grantConsentAndKeyAndStartMissions(session, page);

    await expect(page.getByTestId('zsm-tab-missions')).toBeVisible();
    await expect(page.getByTestId('zsm-tab-history')).toBeVisible();
    await expect(page.getByTestId('zsm-tab-debug')).toHaveCount(0);

    // 3개 미션 병렬 판정 실행 (m0 성공 noul=0.960, m1·m2 진행 중 noul=0.350)
    await session.queueDecisionsResponse({
      m0: 'success',
      m1: 'in_progress',
      m2: 'in_progress',
    });
    await page.evaluate(() => {
      window.__zetaSim.addUserMessage('dbg-u1', '이번 주말엔 아무 약속도 없어요.');
      window.__zetaSim.addCharacterMessage(
        'dbg-c1',
        '그럼 토요일에 우리 둘이 전시회 보러 갈래?',
      );
    });

    await expect(page.getByTestId('zsm-celebration')).toBeVisible();
    await page.getByTestId('zsm-celebration').getByTestId('zsm-celebration-dismiss').click();
    expect(await session.getMockCallCount('decisions')).toBe(3);

    // (3) options.html에서 디버그 모드 ON -> 열려 있는 Zeta 팝오버에 디버그 탭 즉시 표시
    const debugToggle = optionsPage.getByTestId('options-debug-toggle');
    await debugToggle.click();
    await expect(debugToggle).toHaveAttribute('aria-checked', 'true');

    await page.bringToFront();
    const debugTab = page.getByTestId('zsm-tab-debug');
    await expect(debugTab).toBeVisible();
    await debugTab.click();

    const debugPanel = page.getByTestId('zsm-debug-panel');
    await expect(debugPanel).toBeVisible();
    // 관찰 메시지, hasCompleteContext(completeCtx=true), noul 점수(0.960), 로그 및 버튼 확인
    await expect(debugPanel.locator('.zsm-debug-msg-row').first()).toBeVisible();
    await expect(debugPanel).toContainText('completeCtx=true');
    await expect(debugPanel).toContainText('noul: 0.960 (true)');
    await expect(debugPanel).toContainText('noul: 0.350 (uncertain)');
    await expect(debugPanel.locator('.zsm-debug-log-row').first()).toBeVisible();
    await expect(page.getByTestId('zsm-debug-copy-btn')).toBeVisible();

    // (4) '마지막 답변 즉시 재판정' 클릭 -> 남은 활성 미션 2개에 대한 Decisions API 병렬 호출(2회) 트리거 및 결과 갱신
    await session.queueDecisionsResponse({
      m0: 'success',
      m1: 'in_progress',
    });
    const reevalBtn = page.getByTestId('zsm-debug-reeval-btn');
    await expect(reevalBtn).toBeEnabled();
    await reevalBtn.click();

    await expect
      .poll(async () => session!.getMockCallCount('decisions'), { timeout: 6_000 })
      .toBe(5);
    await expect(debugPanel).toContainText('manual: 즉시 재판정');

    // (5) options.html에서 디버그 모드 OFF -> 디버그 탭 즉시 숨김 및 미션 탭 복귀
    await optionsPage.bringToFront();
    await debugToggle.click();
    await expect(debugToggle).toHaveAttribute('aria-checked', 'false');

    await page.bringToFront();
    await expect(page.getByTestId('zsm-tab-debug')).toHaveCount(0);
    await expect(page.getByTestId('zsm-debug-panel')).toHaveCount(0);
    await expect(page.getByTestId('zsm-active-card')).toBeVisible();

    await optionsPage.close();
  });

  test('14. 스크롤이 있는 방에서 메시지 삭제·Virtuoso 재인덱싱 후 대화 이어가기', async () => {
    session = await launchExtensionSession();
    const page = await session.openZetaRoom('room-delete-scroll-14');

    // (1) 스크롤이 실제로 생기도록 초기 대화를 충분히 채운 뒤 미션 생성
    await page.evaluate(() => {
      for (let i = 1; i <= 8; i += 1) {
        window.__zetaSim.addUserMessage(
          `pre-u-${i}`,
          `초기 대화 사용자 메시지 ${i} — 스크롤이 생기도록 충분한 길이를 채워 둡니다.`,
        );
        window.__zetaSim.addCharacterMessage(
          `pre-c-${i}`,
          `초기 대화 캐릭터 답변 ${i} — 실제 제타의 긴 채팅방처럼 스크롤 높이를 확보합니다.`,
        );
      }
    });

    const scrollMetricsBefore = await page.evaluate(() => {
      const scroller = document.querySelector('[data-testid="virtuoso-scroller"]')!;
      return {
        scrollHeight: scroller.scrollHeight,
        clientHeight: scroller.clientHeight,
        scrollTop: scroller.scrollTop,
      };
    });
    expect(scrollMetricsBefore.scrollHeight).toBeGreaterThan(scrollMetricsBefore.clientHeight + 200);
    expect(scrollMetricsBefore.scrollTop).toBeGreaterThan(100);

    await grantConsentAndKeyAndStartMissions(session, page);

    // (2) 경계 메시지(pre-c-8)와 그 직전 메시지(pre-u-8)를 함께 삭제 + Virtuoso 재인덱싱
    await page.evaluate(() => {
      window.__zetaSim.deleteMessagesAndReindex(['pre-u-8', 'pre-c-8']);
    });
    await page.waitForTimeout(450);

    // 재인덱싱된 낮은 index로 새 1턴(u1, c1) 진행 -> 누락 없이 1턴 판정 + m0 달성
    await session.queueDecisionsResponse({
      m0: 'success',
      m1: 'in_progress',
      m2: 'in_progress',
    });
    await page.evaluate(() => {
      window.__zetaSim.addUserMessage('post-u1', '이번 주말엔 일정이 비어 있어요.');
      window.__zetaSim.addCharacterMessage('post-c1', '그럼 토요일에 우리 둘이 전시회 보러 갈래?');
    });

    await expect(page.getByTestId('zsm-celebration')).toBeVisible();
    await expect(page.getByTestId('zsm-celebration')).toContainText('1턴 만에 달성');
    await page.getByTestId('zsm-celebration').getByTestId('zsm-celebration-dismiss').click();
    expect(await session.getMockCallCount('decisions')).toBe(3);
    await expect(page.getByTestId('zsm-mission-item').nth(0)).toHaveAttribute(
      'data-mission-status',
      'succeeded',
    );

    // (3) 경계 이전의 오래된 메시지(pre-u-1) 삭제 + 재인덱싱 -> 이미 달성한 m0 유지 & 불필요 재판정 없음
    await page.evaluate(() => {
      window.__zetaSim.deleteMessagesAndReindex(['pre-u-1']);
    });
    await page.waitForTimeout(500);
    await expect(page.getByTestId('zsm-mission-item').nth(0)).toHaveAttribute(
      'data-mission-status',
      'succeeded',
    );
    expect(await session.getMockCallCount('decisions')).toBe(3);

    // (4) 2턴(post-u2, post-c2) 미달성 후 2턴 전체 삭제 + 재인덱싱 (scrollHeight 축소 + scrollTop 감소 발생)
    await session.queueDecisionsResponse({
      m0: 'in_progress',
      m1: 'in_progress',
    });
    await page.evaluate(() => {
      window.__zetaSim.addUserMessage('post-u2', '그냥 날씨 얘기나 할까요?');
      window.__zetaSim.addCharacterMessage('post-c2', '오늘은 좀 흐리네.');
    });
    await expect
      .poll(async () => session!.getMockCallCount('decisions'), { timeout: 6_000 })
      .toBe(5);

    const scrollTopBeforeTailDelete = await page.evaluate(
      () => document.querySelector('[data-testid="virtuoso-scroller"]')!.scrollTop,
    );
    await page.evaluate(() => {
      window.__zetaSim.deleteMessagesAndReindex(['post-u2', 'post-c2']);
    });
    await page.waitForTimeout(500);
    const scrollTopAfterTailDelete = await page.evaluate(
      () => document.querySelector('[data-testid="virtuoso-scroller"]')!.scrollTop,
    );
    expect(scrollTopAfterTailDelete).toBeLessThan(scrollTopBeforeTailDelete);

    // m0 달성은 유지되고, 이미 판정된 post-c1에 대한 불필요한 재판정 호출도 없어야 함
    await expect(page.getByTestId('zsm-mission-item').nth(0)).toHaveAttribute(
      'data-mission-status',
      'succeeded',
    );
    expect(await session.getMockCallCount('decisions')).toBe(5);

    // (5) 유령 메시지 없이 새 2턴(post-u2b, post-c2b) 전송 -> 정상 판정 및 m1 달성!
    await session.queueDecisionsResponse({
      m0: 'success',
      m1: 'in_progress',
    });
    await page.evaluate(() => {
      window.__zetaSim.addUserMessage('post-u2b', '진지한 표정으로 엉뚱한 농담을 건넨다.');
      window.__zetaSim.addCharacterMessage('post-c2b', '푸하하! 잠깐, 방금 그건 진짜 웃겼다.');
    });

    await expect(page.getByTestId('zsm-celebration')).toBeVisible();
    expect(await session.getMockCallCount('decisions')).toBe(7);
    await expect(page.getByTestId('zsm-mission-item').nth(0)).toHaveAttribute(
      'data-mission-status',
      'succeeded',
    );
    await expect(page.getByTestId('zsm-mission-item').nth(1)).toHaveAttribute(
      'data-mission-status',
      'succeeded',
    );
  });

  test('가상 스크롤로 경계가 유실된 방에서 이전 대화를 불러오면 보류가 해제된다', async () => {
    session = await launchExtensionSession();
    const page = await session.openZetaRoom('room-history');
    await session.setDebugModeViaOptions(true);
    await grantConsentAndKeyAndStartMissions(session, page);
    await page.evaluate(() => window.__zetaSim.navigateRoom('other'));
    await expect(page.getByTestId('zsm-popover')).toHaveCount(0);
    await session.queueDecisionsResponse({ verdict: 'success' }, { count: 3 });
    await page.evaluate(() => {
      window.__zetaSim.navigateRoom('room-history', '테스트', [
        { id: 'greeting-1', role: 'character', text: '인사' },
        { id: 'before', role: 'user', text: '이전 발화' },
        { id: 'u', role: 'user', text: '직전 발화' },
        { id: 'c', role: 'character', text: '답변' },
      ]);
      const [boundary, earlier, user] = document.querySelectorAll('.msg-item');
      boundary!.remove();
      earlier!.remove();
      window.addEventListener('scroll-history', () => {
        user!.before(boundary!, earlier!);
        window.dispatchEvent(new Event('scroll'));
      }, { once: true });
    });
    await expect.poll(() => session!.getMockCallCount('decisions')).toBe(3);
    await page.getByTestId('zsm-entry-btn').click();
    await expect(page.getByText(/위로 스크롤해 이전 대화/)).toHaveCount(3);
    await page.getByTestId('zsm-tab-debug').click();
    await expect(page.getByTestId('zsm-debug-panel')).toContainText('#1~#2 보류 (missing_history)');
    await session.queueDecisionsResponse('all_in_progress', { count: 3 });
    await page.evaluate(() => window.dispatchEvent(new Event('scroll-history')));
    await expect(page.getByTestId('zsm-debug-panel')).toContainText('#1~#3 완전');
    await page.getByTestId('zsm-tab-missions').click();
    await expect(page.getByText(/위로 스크롤해 이전 대화/)).toHaveCount(0);
    expect(await session.getMockCallCount('decisions')).toBe(6);
  });

  async function startHeldReply() {
    session = await launchExtensionSession();
    const page = await session.openZetaRoom('room-recovery', { viewport: { width: 390, height: 844 } });
    await grantConsentAndKeyAndStartMissions(session, page);
    await session.queueDecisionsResponse({ verdict: 'success' }, { count: 3 });
    await page.evaluate(() => {
      window.__zetaSim.addUserMessage('hidden', '직전 발화');
      const user = document.querySelector('.msg-item[data-role="user"]')!;
      user.remove();
      window.__zetaSim.addCharacterMessage('held', '확정 답변');
      window.addEventListener('restore-user', () => {
        const rows = document.querySelectorAll('.msg-item');
        rows[rows.length - 1]!.before(user);
        window.dispatchEvent(new Event('scroll'));
      }, { once: true });
    });
    await expect(page.getByText(/직전 내 메시지를 불러오면/)).toHaveCount(3);
    return { page, browserSession: session };
  }

  test('스크롤 복구 후 동일 답변은 한 번만 재판정한다', async () => {
    const { page, browserSession } = await startHeldReply();
    await browserSession.queueDecisionsResponse(['success', 'in_progress', 'in_progress']);
    await page.evaluate(() => window.dispatchEvent(new Event('restore-user')));
    await expect(page.getByTestId('zsm-celebration')).toBeVisible();
    await page.evaluate(() => window.__zetaSim.triggerDuplicateMutation());
    await page.waitForTimeout(1200);
    expect(await browserSession.getMockCallCount('decisions')).toBe(6);
    await expect(page.getByText(/직전 내 메시지를 불러오면/)).toHaveCount(0);
  });

  for (const change of ['수정', '답변 재생성', '방 전환', '미션 교체', '통신 오류', '통신 오류 후 미션 교체']) {
    test(`문맥 복구 중 ${change} 처리`, async () => {
      const { page, browserSession } = await startHeldReply();
      const retry = change.startsWith('통신 오류');
      await browserSession.queueDecisionsResponse(
        retry
          ? { status: 429, body: { error: { message: 'Resource exhausted' } } }
          : { verdict: 'success', delayMs: 1800 },
        { count: 3 },
      );
      await page.evaluate(() => window.dispatchEvent(new Event('restore-user')));
      await expect.poll(() => browserSession.getMockCallCount('decisions')).toBe(6);
      // 미션 교체 시 교체된 1개는 경계가 갱신되므로 남은 기존 2개만 재판정한다.
      const followUpCount = change === '방 전환' ? 0 : change.includes('미션 교체') ? 2 : 3;
      if (followUpCount > 0) {
        await browserSession.queueDecisionsResponse('all_in_progress', { count: followUpCount });
      }
      if (retry) {
        await expect(page.getByTestId('zsm-retry-btn')).toBeVisible();
        if (change === '통신 오류 후 미션 교체') {
          await browserSession.enqueueMock({
            match: 'generate', body: buildGenerateContentResponse([DEFAULT_MISSION_SET_B[0]!]),
          });
          await page.getByTestId('zsm-regenerate-btn').first().click();
          await expect(page.getByTestId('zsm-mission-item').first()).toContainText(DEFAULT_MISSION_SET_B[0]!.description);
          await expect(page.getByTestId('zsm-retry-btn')).toBeEnabled();
        }
        await page.evaluate(() => window.__zetaSim.triggerDuplicateMutation());
        await page.waitForTimeout(600);
        expect(await browserSession.getMockCallCount('decisions')).toBe(6);
        await page.getByTestId('zsm-retry-btn').click();
      } else if (change === '미션 교체') {
        await browserSession.enqueueMock({ match: 'generate', body: buildGenerateContentResponse([DEFAULT_MISSION_SET_B[0]!]) });
        await page.getByTestId('zsm-regenerate-btn').first().click();
        await expect(page.getByTestId('zsm-mission-item').first()).toContainText(DEFAULT_MISSION_SET_B[0]!.description);
      } else {
        await page.evaluate((kind) => {
          if (kind === '수정') window.__zetaSim.editMessage('hidden', '변경된 발화');
          if (kind === '답변 재생성') window.__zetaSim.regenerateTailMessage('held', 'replacement', '다른 답변');
          if (kind === '방 전환') window.__zetaSim.navigateRoom('other-room');
        }, change);
      }
      const expectedTotalCalls = 6 + followUpCount;
      if (change !== '방 전환') {
        await expect.poll(() => browserSession.getMockCallCount('decisions')).toBe(expectedTotalCalls);
        await expect(page.getByText(/직전 내 메시지를 불러오면/)).toHaveCount(0);
      }
      await page.waitForTimeout(2000);
      await expect(page.getByTestId('zsm-celebration')).toHaveCount(0);
      expect(await browserSession.getMockCallCount('decisions')).toBe(expectedTotalCalls);
    });
  }

  test('전체 문자 예산과 개별 교체 경계 및 보류 안내', async () => {
    session = await launchExtensionSession();
    const page = await session.openZetaRoom('room-budget', { viewport: { width: 1440, height: 900 } });
    await session.setDebugModeViaOptions(true);
    await page.evaluate(() => {
      document.documentElement.className = 'light';
      document.documentElement.dataset.theme = 'light';
    });
    await grantConsentAndKeyAndStartMissions(session, page);
    await session.queueDecisionsResponse('all_in_progress', { count: 3 });
    await page.evaluate(() => {
      window.__zetaSim.addUserMessage('u1', '가'.repeat(1201));
      window.__zetaSim.addCharacterMessage('c1', '나'.repeat(3001));
    });
    await expect.poll(() => session!.getMockCallCount('decisions')).toBe(3);
    const turn1Calls = await session.getMockCalls('decisions');
    for (const call of turn1Calls) {
      const input = String(call.body?.input ?? '');
      expect(input).toContain('가'.repeat(1201));
      expect(input).toContain('나'.repeat(3001));
    }
    await session.enqueueMock({ match: 'generate', body: buildGenerateContentResponse([DEFAULT_MISSION_SET_B[0]!]) });
    await page.getByTestId('zsm-regenerate-btn').first().click();
    await expect(page.getByTestId('zsm-mission-item').first()).toContainText(DEFAULT_MISSION_SET_B[0]!.description);
    await session.queueDecisionsResponse('all_in_progress', { count: 3 });
    await page.evaluate(() => {
      window.__zetaSim.addUserMessage('u2', '다음');
      window.__zetaSim.addCharacterMessage('c2', '두 번째');
    });
    await expect.poll(() => session!.getMockCallCount('decisions')).toBe(6);
    const turn2Calls = (await session.getMockCalls('decisions')).slice(3, 6);
    expect(turn2Calls.length).toBe(3);
    const regeneratedInput = String(turn2Calls[0]?.body?.input ?? '');
    const existingMissionInput = String(turn2Calls[1]?.body?.input ?? '');
    // 개별 교체된 미션 1의 요청은 교체 이후 메시지(u2, c2)만 물리적으로 포함하고 교체 이전(u1, c1)과 타 미션 설명을 배제한다.
    expect(regeneratedInput).toContain(DEFAULT_MISSION_SET_B[0]!.description);
    expect(regeneratedInput).toContain('다음');
    expect(regeneratedInput).toContain('두 번째');
    expect(regeneratedInput).not.toContain('가'.repeat(1201));
    expect(regeneratedInput).not.toContain('나'.repeat(3001));
    expect(regeneratedInput).not.toContain(DEFAULT_MISSION_SET_A[1]!.description);
    expect(regeneratedInput).not.toContain('[미션 1');
    // 교체되지 않은 기존 미션 2의 요청은 경계 이후 전체 대화(u1, c1, u2, c2)를 모두 포함한다.
    expect(existingMissionInput).toContain(DEFAULT_MISSION_SET_A[1]!.description);
    expect(existingMissionInput).toContain('가'.repeat(1201));
    expect(existingMissionInput).toContain('나'.repeat(3001));
    expect(existingMissionInput).toContain('다음');
    expect(existingMissionInput).toContain('두 번째');
    expect(existingMissionInput).not.toContain(DEFAULT_MISSION_SET_B[0]!.description);
    for (const call of turn2Calls) {
      const qKeys = Object.keys((call.body?.questions as Record<string, unknown>) ?? {});
      expect(qKeys).toContain('success_0');
      expect(qKeys).toContain('invalid_proxy_narration');
      expect(qKeys.some((k) => /^m\d+__/.test(k))).toBe(false);
    }
    await page.getByTestId('zsm-tab-debug').click();
    await expect(page.getByTestId('zsm-debug-panel')).toContainText('#3~#4 완전');
    await page.getByTestId('zsm-tab-missions').click();
    await session.queueDecisionsResponse({ verdict: 'success' }, { count: 3 });
    await page.evaluate(() => {
      window.__zetaSim.addUserMessage('u3', '다'.repeat(49800));
      window.__zetaSim.addCharacterMessage('c3', '세 번째');
    });
    await expect(page.getByText(/대화가 판정 범위를 넘었어요/)).toHaveCount(3);
    await expect(page.getByText(/위로 스크롤/)).toHaveCount(0);
    await page.evaluate(() => {
      window.__zetaSim.addUserMessage('u4', '다음');
      window.__zetaSim.addCharacterMessage('c4', '라'.repeat(49801));
    });
    await expect(page.getByText(/메시지가 너무 길어/)).toHaveCount(3);
    await expect(page.getByText(/위로 스크롤/)).toHaveCount(0);
    await page.getByTestId('zsm-tab-debug').click();
    await expect(page.getByTestId('zsm-debug-panel')).toContainText('미전송 보류 (message_too_long)');
    await page.evaluate(() => window.__zetaSim.triggerDuplicateMutation());
    await page.waitForTimeout(1000);
    expect(await session.getMockCallCount('decisions')).toBe(9);
  });
});
