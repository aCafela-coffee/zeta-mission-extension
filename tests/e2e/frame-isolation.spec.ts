import { expect, test } from '@playwright/test';
import {
  buildGenerateContentResponse,
  DEFAULT_MISSION_SET_A,
  DEFAULT_MISSION_SET_B,
  launchExtensionSession,
} from './helpers/extensionHarness';

test('이전 방 iframe이 남아 있어도 전환 후 생성 요청에는 새 방 대화만 담는다', async () => {
  const session = await launchExtensionSession();
  try {
    await session.configureApiKeyViaOptions('FAKE-ZSM-FRAME-TEST');
    await session.setConsentViaRuntime(true);
    const page = await session.openZetaRoom('room-iframe-a');
    const previousFrame = page.frameLocator('iframe').first();
    const previousText = '토요일에 우리 둘이 영화 볼래?';
    await expect(previousFrame.locator('[data-key="message-pre-iframe-c1"]')).toContainText(previousText);
    const entry = page.getByTestId('zsm-entry-btn');
    const items = page.getByTestId('zsm-mission-item');
    const generate = async (reroll = false) => {
      const missions = reroll ? DEFAULT_MISSION_SET_B : DEFAULT_MISSION_SET_A;
      await session.enqueueMock({ match: 'generate', body: buildGenerateContentResponse(missions) });
      await (reroll ? page.getByTestId('zsm-reroll-btn') : entry).click();
      await expect(items.first()).toContainText(missions[0]!.description);
      return JSON.stringify((await session.getMockCalls('generate')).at(-1)?.body);
    };
    await page.waitForTimeout(500);
    expect(await generate()).toContain(previousText);

    await page.evaluate(() => {
      document.querySelector('iframe')!.style.display = 'none';
      history.pushState({}, '', '/ko/rooms/room-iframe-b');
      window.dispatchEvent(new PopStateEvent('popstate'));
    });
    await expect(page.getByTestId('zsm-popover')).toHaveCount(0);
    await page.waitForTimeout(500);
    const beforeMount = await generate();
    expect(beforeMount).not.toContain(previousText);
    expect(beforeMount).not.toContain('차분하지만 다정한 건축가');

    // 새 문서가 관찰되기 시작한 후에도 이전 문서에서 지연된 변경이 도착할 수 있다.
    const newText = '새 방의 전용 대화';
    await page.route('https://frame.pingpong.ai/v2/room-b.html', (route) =>
      route.fulfill({
        contentType: 'text/html; charset=utf-8',
        body: `<div data-key="message-b" data-index="0" data-role="user">
          <div class="chat whitespace-pre-wrap">${newText}</div></div>`,
      }),
    );
    await page.evaluate(() => {
      const frame = document.createElement('iframe');
      frame.src = 'https://frame.pingpong.ai/v2/room-b.html';
      document.querySelector('main')!.append(frame);
    });
    await expect(page.frameLocator('iframe').last().locator('[data-key="message-b"]')).toHaveText(newText);
    await page.waitForTimeout(500);
    await previousFrame.locator('body').evaluate(() => {
      window.__zetaSim.addUserMessage('late-a', '이전 방의 지연 메시지');
    });
    await page.waitForTimeout(500);
    const afterMount = await generate(true);
    expect(afterMount).toContain(newText);
    expect(afterMount).not.toContain(previousText);
    expect(afterMount).not.toContain('이전 방의 지연 메시지');
    expect(afterMount).not.toContain('차분하지만 다정한 건축가');

    // A의 iframe 문서에 B의 대화가 들어와도 A 복귀 시 다시 전달하면 안 된다.
    await previousFrame.locator('body').evaluate(() => {
      window.__zetaSim.addUserMessage('only-b', 'B에서만 작성한 대화');
    });
    await page.waitForTimeout(500);
    await page.evaluate(() => {
      document.querySelector('iframe')!.style.display = '';
      history.pushState({}, '', '/ko/rooms/room-iframe-a');
      window.dispatchEvent(new PopStateEvent('popstate'));
    });
    await expect(page.getByTestId('zsm-popover')).toHaveCount(0);
    await page.waitForTimeout(500);
    await entry.click();
    await expect(items.first()).toContainText(DEFAULT_MISSION_SET_A[0]!.description);
    const afterReturn = await generate(true);
    expect(afterReturn).not.toContain('B에서만 작성한 대화');
    expect(afterReturn).not.toContain(newText);
  } finally {
    await session.close();
  }
});

test('이전 방에서 시작한 iframe 로딩이 방 전환 후 끝나도 숨은 대화를 전송하지 않는다', async () => {
  const session = await launchExtensionSession();
  let release!: () => void;
  const responseGate = new Promise<void>((resolve) => { release = resolve; });
  try {
    await session.configureApiKeyViaOptions('FAKE-ZSM-FRAME-TEST');
    await session.setConsentViaRuntime(true);
    const page = await session.context.newPage();
    const lateText = '늦게 도착한 이전 방 대화';
    await page.route('https://frame.pingpong.ai/v2/index.html*', async (route) => {
      await responseGate;
      await route.fulfill({
        contentType: 'text/html; charset=utf-8',
        body: `<div data-key="message-late" data-index="0" data-role="user">
          <div class="chat whitespace-pre-wrap">${lateText}</div></div>`,
      });
    });
    const requested = page.waitForRequest('https://frame.pingpong.ai/v2/index.html*');
    await page.goto('https://zeta-ai.io/ko/rooms/room-iframe-a', { waitUntil: 'domcontentloaded' });
    await requested;
    await page.evaluate(() => {
      document.querySelector('iframe')!.style.display = 'none';
      history.pushState({}, '', '/ko/rooms/room-iframe-b');
      window.dispatchEvent(new PopStateEvent('popstate'));
    });
    release();
    const lateMessage = page.frameLocator('iframe').locator('[data-key="message-late"]');
    await expect(lateMessage).toHaveText(lateText);
    await page.waitForTimeout(500);
    await session.enqueueMock({ match: 'generate', body: buildGenerateContentResponse(DEFAULT_MISSION_SET_A) });
    await page.getByTestId('zsm-entry-btn').click();
    await expect(page.getByTestId('zsm-mission-item')).toHaveCount(3);
    const request = (await session.getMockCalls('generate'))[0];
    expect(request?.body).toBeTruthy();
    expect(JSON.stringify(request?.body)).not.toContain(lateText);
  } finally {
    release();
    await session.close();
  }
});
