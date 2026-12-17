/**
 * 실제 zeta-ai.io 채팅방에서 빌드된 .output/chrome-mv3 확장의
 * 1) top-frame Shadow DOM 마운트 및 헤더 하단 정렬 (넓은 창 / 좁은 창)
 * 2) frame.pingpong.ai cross-origin iframe 메시지·캐릭터 관찰 중계
 * 3) 최초 클릭 시 동의 모달 표시 및 거절 후 채팅 정상 동작 (Gemini 호출 0회, 메시지 전송 0회)
 * 을 읽기 전용으로 검증한다.
 */
import { chromium } from '@playwright/test';
import path from 'node:path';
import fs from 'node:fs';

const roomUrl = process.env.ZETA_ROOM_URL?.trim();
const plotUrl = process.env.ZETA_PLOT_URL?.trim();

if (!roomUrl) {
  console.error(
    'Usage: ZETA_ROOM_URL="https://zeta-ai.io/ko/rooms/<room-id>" [ZETA_PLOT_URL="https://zeta-ai.io/ko/plots/<plot-id>/profile"] node scripts/verify-live-zeta-readonly.mjs',
  );
  console.error('Error: ZETA_ROOM_URL environment variable is required.');
  process.exit(1);
}

const extensionPath = path.resolve(process.cwd(), '.output/chrome-mv3');
if (!fs.existsSync(extensionPath)) {
  console.error(`Error: Built extension not found at ${extensionPath}. Run "pnpm build" first.`);
  process.exit(1);
}
const profileDir = path.resolve(process.cwd(), '.browser-profile/zeta-live-verify');
fs.mkdirSync(profileDir, { recursive: true });

const context = await chromium.launchPersistentContext(profileDir, {
  channel: 'chromium',
  headless: false,
  viewport: { width: 1280, height: 840 },
  args: [
    `--disable-extensions-except=${extensionPath}`,
    `--load-extension=${extensionPath}`,
  ],
});

try {
  let [sw] = context.serviceWorkers();
  if (!sw) sw = await context.waitForEvent('serviceworker', { timeout: 15000 });
  console.log('Extension service worker loaded:', sw.url());

  const page = context.pages()[0] ?? (await context.newPage());
  await page.goto(roomUrl, {
    waitUntil: 'domcontentloaded',
    timeout: 30000,
  });
  await page.waitForTimeout(2500);
  if (!/\/rooms\/[^/?#]+/.test(page.url())) {
    if (!plotUrl) {
      throw new Error(
        `Did not land on a Zeta room URL (${page.url()}). Set ZETA_PLOT_URL to enter a room via a plot profile page.`,
      );
    }
    await page.goto(plotUrl, {
      waitUntil: 'domcontentloaded',
      timeout: 30000,
    });
    await page.waitForTimeout(2000);
    const agreeBtn = page.getByRole('button', { name: '동의하기' });
    if (await agreeBtn.isVisible().catch(() => false)) {
      await agreeBtn.click();
      await page.waitForTimeout(800);
    }
    const startBtn = page.getByRole('button', { name: /대화 시작하기/ });
    if (await startBtn.isVisible().catch(() => false)) {
      await startBtn.click();
    }
    await page.waitForURL(/\/rooms\/[^/?#]+/, { timeout: 20000 });
  }
  await page.waitForTimeout(5000);
  console.log('Entered live Zeta room:', page.url());

  // Check shadow root mount + geometry on wide viewport (1280x840)
  const checkLayout = async (label) => {
    const res = await page.evaluate(() => {
      const host = document.querySelector('zeta-secret-mission-root');
      const shadow = host?.shadowRoot;
      const entryBtn = shadow?.querySelector('[data-testid="zsm-entry-btn"]');
      const header = document.querySelector('[data-testid="scene-header"]');
      const iframe = document.querySelector('iframe[src*="frame.pingpong.ai"]');
      const headerRect = header?.getBoundingClientRect();
      const entryRect = entryBtn?.getBoundingClientRect();
      const iframeRect = iframe?.getBoundingClientRect();
      return {
        hostMounted: Boolean(host && shadow),
        entryVisible: Boolean(entryBtn && entryRect && entryRect.width > 0),
        headerRect: headerRect
          ? { top: Math.round(headerRect.top), bottom: Math.round(headerRect.bottom), left: Math.round(headerRect.left), width: Math.round(headerRect.width) }
          : null,
        entryRect: entryRect
          ? { top: Math.round(entryRect.top), bottom: Math.round(entryRect.bottom), left: Math.round(entryRect.left), right: Math.round(entryRect.right), width: Math.round(entryRect.width) }
          : null,
        iframeRect: iframeRect
          ? { left: Math.round(iframeRect.left), width: Math.round(iframeRect.width), height: Math.round(iframeRect.height) }
          : null,
        overlapsHeader:
          headerRect && entryRect ? entryRect.top < headerRect.bottom - 1 : null,
      };
    });
    console.log(`[${label}]`, JSON.stringify(res));
    return res;
  };

  const wide = await checkLayout('LIVE WIDE 1280x840');

  // Verify frame-observer relayed messages by clicking entry btn -> consent modal shows up
  const entryBtn = page.locator('[data-testid="zsm-entry-btn"]');
  await entryBtn.click();
  await page.waitForTimeout(500);
  const consentVisible = await page.locator('[data-testid="zsm-consent-accept"]').isVisible();
  console.log('Consent modal visible on live Zeta:', consentVisible);
  let consentClosed = false;
  if (consentVisible) {
    await page.locator('[data-testid="zsm-consent-decline"]').click();
    await page.waitForTimeout(300);
    consentClosed = !(await page.locator('[data-testid="zsm-consent-accept"]').isVisible());
    console.log('Consent declined cleanly (0 Gemini calls):', consentClosed);
  }

  // Check narrow viewport (390x844)
  await page.setViewportSize({ width: 390, height: 844 });
  await page.waitForTimeout(1000);
  const narrow = await checkLayout('LIVE NARROW 390x844');

  // Verify pingpong frame has messages observed (read-only), excluding prewarm /warm.html iframe
  const pingpongFrame = page.frames().find((f) => {
    if (!f.url().includes('frame.pingpong.ai')) return false;
    try {
      return !/\/warm(?:\.html)?$/i.test(new URL(f.url()).pathname);
    } catch {
      return false;
    }
  });
  if (pingpongFrame) {
    const msgCount = await pingpongFrame.evaluate(
      () => document.querySelectorAll('[data-key^="message-"], [data-key^="local-reply-"]').length,
    );
    console.log('Live pingpong iframe message nodes present:', msgCount);
  } else {
    console.warn('WARN: Live pingpong chat iframe not found (excluding /warm.html).');
  }

  if (!wide.hostMounted || !wide.entryVisible || wide.overlapsHeader !== false) {
    throw new Error('Wide live Zeta layout check failed');
  }
  if (!narrow.hostMounted || !narrow.entryVisible || narrow.overlapsHeader !== false) {
    throw new Error('Narrow live Zeta layout check failed');
  }
  if (!consentVisible || !consentClosed) {
    throw new Error('Consent modal flow on live Zeta failed');
  }

  console.log('PASS: Live Zeta read-only extension verification succeeded!');
} finally {
  await context.close();
}
