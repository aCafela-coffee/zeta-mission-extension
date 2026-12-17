import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { chromium } from '@playwright/test';

const ROOT_DIR = process.cwd();
const EXTENSION_PATH = path.resolve(ROOT_DIR, '.output/chrome-mv3');
const FIXTURE_PATH = path.resolve(ROOT_DIR, 'tests/e2e/fixtures/synthetic-zeta.html');
const SCREENSHOT_DIR = path.resolve(ROOT_DIR, '.playwright/screenshots');

const FAKE_KEY = 'FAKE-VISUAL-SNAPSHOT-KEY-ONLY';

const MOCK_MISSIONS = [
  {
    description:
      '내가 먼저 만나자고 하지 않고 상대가 주말에 단둘이 만나자고 제안하게 하세요.',
    successCriteria: ['캐릭터가 이번 답변에서 사용자와 주말에 단둘이 만나자고 제안했다.'],
    failureCriteria: ['사용자가 이번 약속을 먼저 제안했다.'],
    invalidCriteria: ['사용자가 제안을 직접 지시했거나 캐릭터의 행동을 대신 서술했다.'],
    hint: '주말에 일정이 비었다는 이야기만 살짝 꺼내 보세요.',
  },
  {
    description: '과장된 개그 대신 은근한 농담으로 상대를 소리 내어 웃게 만드세요.',
    successCriteria: ['캐릭터가 이번 답변에서 실제로 소리 내어 웃었다.'],
    failureCriteria: ['사용자가 과장된 개그를 먼저 던졌다.'],
    invalidCriteria: ['사용자가 웃음을 대신 서술했다.'],
    hint: '평소와 다른 엉뚱한 비유를 진지하게 던져 보세요.',
  },
  {
    description: '상대가 어릴 적에 가장 좋아했던 장소나 추억 이야기를 직접 털어놓게 하세요.',
    successCriteria: ['캐릭터가 어린 시절 추억을 구체적으로 이야기했다.'],
    failureCriteria: [],
    invalidCriteria: ['사용자가 추억을 대신 서술했다.'],
    hint: '지금 있는 공간과 닮은 옛날 풍경을 먼저 떠올려 보세요.',
  },
];

function rectsOverlap(a, b) {
  const eps = 1;
  return !(
    a.x + a.width <= b.x + eps ||
    b.x + b.width <= a.x + eps ||
    a.y + a.height <= b.y + eps ||
    b.y + b.height <= a.y + eps
  );
}

async function assertNoOverlapWithHost(page, targetLocator, label, vpWidth, options = {}) {
  const extBox = await targetLocator.boundingBox();
  const headerBox = await page.getByTestId('scene-header').boundingBox();
  const dockBox = await page.getByTestId('chat-bottom-dock').boundingBox();
  const textareaBox = await page.locator('textarea[placeholder="내용 입력하기"]').boundingBox();
  const sendBox = await page.getByTestId('chat-send-button').boundingBox();

  if (!extBox || !headerBox || !dockBox || !textareaBox || !sendBox) {
    throw new Error(`[${label}] Bounding box missing during layout verification.`);
  }
  if (extBox.x < 0 || extBox.x + extBox.width > vpWidth + 1) {
    throw new Error(
      `[${label}] Extension UI overflows viewport width (${vpWidth}px): ${JSON.stringify(extBox)}`,
    );
  }
  if (typeof options.maxWidth === 'number' && extBox.width > options.maxWidth) {
    throw new Error(
      `[${label}] Extension UI width (${extBox.width}px) exceeds maxWidth (${options.maxWidth}px)`,
    );
  }
  if (options.requireRightAligned) {
    const headerCenterX = headerBox.x + headerBox.width / 2;
    if (extBox.x <= headerCenterX) {
      throw new Error(
        `[${label}] Extension UI is not right-aligned: extX=${extBox.x}, headerCenterX=${headerCenterX}`,
      );
    }
  }

  const checks = [
    ['scene-header', headerBox],
    ['chat-bottom-dock', dockBox],
    ['textarea', textareaBox],
    ['chat-send-button', sendBox],
  ];
  for (const [name, box] of checks) {
    if (rectsOverlap(extBox, box)) {
      throw new Error(
        `[${label}] Extension UI overlaps ${name}: ext=${JSON.stringify(extBox)} vs ${name}=${JSON.stringify(box)}`,
      );
    }
  }
}

async function installMockGeminiInSW(sw) {
  await sw.evaluate((missions) => {
    const g = globalThis;
    if (!g.__zsmOriginalFetch) {
      g.__zsmOriginalFetch = globalThis.fetch.bind(globalThis);
    }

    globalThis.fetch = async (input, init) => {
      const url =
        typeof input === 'string'
          ? input
          : input instanceof URL
            ? input.toString()
            : input.url;

      if (!url.startsWith('https://generativelanguage.googleapis.com/')) {
        return g.__zsmOriginalFetch(input, init);
      }

      if (url.includes(':generateContent')) {
        return new Response(
          JSON.stringify({
            candidates: [
              {
                content: {
                  parts: [{ text: JSON.stringify({ missions }) }],
                },
              },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }

      if (url.includes('/v1beta/decisions')) {
        let reqBody = null;
        try {
          reqBody = typeof init?.body === 'string' ? JSON.parse(init.body) : null;
        } catch {
          reqBody = null;
        }
        const questions = reqBody?.questions || {};
        const inputText = typeof reqBody?.input === 'string' ? reqBody.input : '';
        const isFirstMission = inputText.includes(`- 내용: ${missions[0].description}`);
        const answers = {};
        // 미션별 병렬 판정에서 첫 번째 미션('주말에 단둘이')만 달성(1/3)하고 나머지 2개는 진행 중으로 유지한다.
        for (const key of Object.keys(questions)) {
          if (isFirstMission) {
            if (key.startsWith('success_')) answers[key] = { noul: 0.96 };
            else if (key.startsWith('failure_')) answers[key] = { noul: 0.02 };
            else answers[key] = { noul: 0.01 };
          } else {
            if (key.startsWith('success_')) answers[key] = { noul: 0.35 };
            else if (key.startsWith('failure_')) answers[key] = { noul: 0.02 };
            else answers[key] = { noul: 0.01 };
          }
        }
        return new Response(JSON.stringify({ answers }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }

      return new Response('{}', { status: 404 });
    };
  }, MOCK_MISSIONS);
}

async function main() {
  if (!fs.existsSync(path.join(EXTENSION_PATH, 'manifest.json'))) {
    throw new Error(`Built extension not found at ${EXTENSION_PATH}. Run "npm run build" first.`);
  }

  fs.mkdirSync(SCREENSHOT_DIR, { recursive: true });
  for (const existing of fs.readdirSync(SCREENSHOT_DIR)) {
    if (existing.endsWith('.png')) {
      fs.unlinkSync(path.join(SCREENSHOT_DIR, existing));
    }
  }

  const syntheticHtml = fs.readFileSync(FIXTURE_PATH, 'utf8');
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'zsm-visual-profile-'));
  const headless = process.env.CI === '1' || process.env.ZSM_HEADLESS === '1';

  let context;
  try {
    context = await chromium.launchPersistentContext(userDataDir, {
      channel: 'chromium',
      headless,
      viewport: { width: 1440, height: 900 },
      args: [
        `--disable-extensions-except=${EXTENSION_PATH}`,
        `--load-extension=${EXTENSION_PATH}`,
      ],
    });

    await context.route('https://zeta-ai.io/**', async (route) => {
      const parsed = new URL(route.request().url());
      if (
        /^\/(?:[a-z]{2}\/)?(?:rooms|chats)\/[^/]+/i.test(parsed.pathname) ||
        parsed.pathname === '/ko'
      ) {
        await route.fulfill({
          status: 200,
          contentType: 'text/html; charset=utf-8',
          body: syntheticHtml,
        });
        return;
      }
      await route.fulfill({ status: 204, body: '' });
    });

    await context.route('https://frame.pingpong.ai/**', async (route) => {
      await route.fulfill({ status: 204, body: '' });
    });

    let sw = context.serviceWorkers()[0];
    if (!sw) {
      sw = await context.waitForEvent('serviceworker', { timeout: 15_000 });
    }
    const extensionId = new URL(sw.url()).host;
    await installMockGeminiInSW(sw);

    // 1. options.html에서 가짜 API 키 설정 (시각 검증은 모의 키/모의 응답만 사용)
    const optionsPage = await context.newPage();
    await optionsPage.setViewportSize({ width: 1280, height: 840 });
    await optionsPage.goto(`chrome-extension://${extensionId}/options.html`, {
      waitUntil: 'domcontentloaded',
    });
    await optionsPage.getByTestId('options-api-key-input').fill(FAKE_KEY);
    await optionsPage.getByTestId('options-save-key-btn').click();
    await optionsPage.getByTestId('options-key-status').waitFor({ state: 'visible' });

    // 2. 넓은 창(1440x900) 우측 끝 최소 단일 '미션' 버튼 (wide-entry.png)
    const page = await context.newPage();
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto('https://zeta-ai.io/ko/rooms/visual-demo-room', {
      waitUntil: 'domcontentloaded',
    });
    await page.locator('zeta-secret-mission-root').waitFor({ state: 'attached' });
    await page.evaluate(() => {
      window.__zetaSim.addUserMessage('vis-u0', '선배, 오늘도 도서관 창가 자리에 계셨네요.');
      window.__zetaSim.addCharacterMessage(
        'vis-c0',
        '여기가 제일 조용하거든. 너도 과제 때문에 온 거야? 커피라도 한 잔 사 올까.',
      );
    });
    await page.getByTestId('zsm-entry-btn').waitFor({ state: 'visible' });
    await page.waitForTimeout(250);
    await assertNoOverlapWithHost(page, page.getByTestId('zsm-entry-btn'), 'wide-entry', 1440, {
      maxWidth: 120,
      requireRightAligned: true,
    });
    await page.screenshot({ path: path.join(SCREENSHOT_DIR, 'wide-entry.png') });

    // 3. 좁은 창(390x844) 우측 끝 최소 단일 '미션' 버튼 (narrow-entry.png)
    await page.setViewportSize({ width: 390, height: 844 });
    await page.waitForTimeout(250);
    await assertNoOverlapWithHost(page, page.getByTestId('zsm-entry-btn'), 'narrow-entry', 390, {
      maxWidth: 120,
      requireRightAligned: true,
    });
    await page.screenshot({ path: path.join(SCREENSHOT_DIR, 'narrow-entry.png') });

    // 4. 넓은 창(1440x900) 우측 팝오버 '미션' 탭 — 3개 동시 미션 + 1번 힌트 (wide-popover-missions.png)
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.waitForTimeout(200);
    await page.getByTestId('zsm-entry-btn').click();
    await page.getByTestId('zsm-consent-accept').click();
    const missionItems = page.getByTestId('zsm-mission-item');
    await missionItems.nth(2).waitFor({ state: 'visible' });
    await missionItems.nth(0).getByTestId('zsm-hint-btn').click();
    await missionItems.nth(0).getByTestId('zsm-hint-box').waitFor({ state: 'visible' });
    await page.waitForTimeout(250);
    await assertNoOverlapWithHost(
      page,
      page.getByTestId('zsm-popover'),
      'wide-popover-missions',
      1440,
    );
    await page.screenshot({ path: path.join(SCREENSHOT_DIR, 'wide-popover-missions.png') });

    // 5. 좁은 창(390x844) 팝오버 '미션' 탭 — 헤더·입력창 비겹침 검증 (narrow-popover-missions.png)
    await page.setViewportSize({ width: 390, height: 844 });
    await page.waitForTimeout(300);
    await assertNoOverlapWithHost(
      page,
      page.getByTestId('zsm-popover'),
      'narrow-popover-missions',
      390,
    );
    await page.screenshot({ path: path.join(SCREENSHOT_DIR, 'narrow-popover-missions.png') });

    // 6. 넓은 창(1440x900) 컴팩트 우측 축하 토스트 (wide-celebration.png)
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.waitForTimeout(200);
    await page.getByTestId('zsm-popover-close').click();
    await page.evaluate(() => {
      window.__zetaSim.addUserMessage(
        'vis-u1',
        '이번 주 내내 과제만 해서 그런지 주말엔 아무 일정도 없네요.',
      );
      window.__zetaSim.addCharacterMessage(
        'vis-c1',
        '그래? 마침 나도 토요일이 비는데, 우리 둘이 미술관 갔다가 저녁 먹을래?',
      );
    });
    await page.getByTestId('zsm-celebration').waitFor({ state: 'visible', timeout: 8_000 });
    await page.waitForTimeout(300);
    await assertNoOverlapWithHost(
      page,
      page.getByTestId('zsm-celebration'),
      'wide-celebration',
      1440,
      { maxWidth: 360 },
    );
    await page.screenshot({ path: path.join(SCREENSHOT_DIR, 'wide-celebration.png') });

    // 7. 넓은 창(1440x900) 팝오버 '기록' 탭 (wide-popover-history.png)
    await page.getByTestId('zsm-celebration').getByTestId('zsm-celebration-dismiss').click();
    await page.getByTestId('zsm-entry-btn').click();
    await page.getByTestId('zsm-tab-history').click();
    await page.getByTestId('zsm-history-item').first().waitFor({ state: 'visible' });
    await page.waitForTimeout(250);
    await assertNoOverlapWithHost(
      page,
      page.getByTestId('zsm-popover'),
      'wide-popover-history',
      1440,
    );
    await page.screenshot({ path: path.join(SCREENSHOT_DIR, 'wide-popover-history.png') });

    // 8. 넓은 창(1440x900) 팝오버 '디버그' 탭 (wide-popover-debug.png)
    await optionsPage.bringToFront();
    await optionsPage.getByTestId('options-debug-toggle').click();
    await page.bringToFront();
    await page.getByTestId('zsm-tab-debug').waitFor({ state: 'visible' });
    await page.getByTestId('zsm-tab-debug').click();
    await page.getByTestId('zsm-debug-panel').waitFor({ state: 'visible' });
    await page.waitForTimeout(250);
    await assertNoOverlapWithHost(
      page,
      page.getByTestId('zsm-popover'),
      'wide-popover-debug',
      1440,
    );
    await page.screenshot({ path: path.join(SCREENSHOT_DIR, 'wide-popover-debug.png') });

    // 9. 단순화된 설정 페이지 스크린샷 (options-page.png: API 키 + 디버그 모드 + 달성 기록 1건)
    await optionsPage.bringToFront();
    await optionsPage.reload({ waitUntil: 'domcontentloaded' });
    await optionsPage.getByTestId('options-key-status').waitFor({ state: 'visible' });
    await optionsPage.getByTestId('options-debug-toggle').waitFor({ state: 'visible' });
    await optionsPage.waitForTimeout(250);
    await optionsPage.screenshot({
      path: path.join(SCREENSHOT_DIR, 'options-page.png'),
      fullPage: true,
    });

    const saved = fs.readdirSync(SCREENSHOT_DIR).sort();
    console.log(`Captured ${saved.length} UI screenshots in ${SCREENSHOT_DIR}:`);
    for (const file of saved) {
      console.log(`  - ${file}`);
    }
  } finally {
    if (context) {
      await context.close();
    }
    fs.rmSync(userDataDir, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error('Failed to capture UI screenshots:', err);
  process.exit(1);
});
