import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { chromium, expect, type BrowserContext, type Page, type Worker } from '@playwright/test';

export const EXTENSION_PATH = path.resolve(process.cwd(), '.output/chrome-mv3');
export const SYNTHETIC_ZETA_PATH = path.resolve(
  process.cwd(),
  'tests/e2e/fixtures/synthetic-zeta.html',
);

const SYNTHETIC_ZETA_HTML = fs.readFileSync(SYNTHETIC_ZETA_PATH, 'utf8');

export interface MockMissionSeed {
  description: string;
  successCriteria: string[];
  failureCriteria: string[];
  invalidCriteria: string[];
  hint: string;
}

export const DEFAULT_MISSION_SET_A: MockMissionSeed[] = [
  {
    description:
      '내가 먼저 만나자고 하지 않고 상대가 주말에 단둘이 만나자고 제안하게 하세요.',
    successCriteria: ['캐릭터가 이번 답변에서 사용자와 주말에 단둘이 만나자고 제안했다.'],
    failureCriteria: ['사용자가 이번 약속을 먼저 제안했다.'],
    invalidCriteria: [
      '사용자가 제안을 직접 지시했거나 캐릭터의 행동을 대신 서술했다.',
    ],
    hint: '주말에 일정이 비었다는 이야기만 살짝 꺼내 보세요.',
  },
  {
    description: '과장된 개그 대신 은근한 농담으로 상대를 소리 내어 웃게 만드세요.',
    successCriteria: ['캐릭터가 이번 답변에서 실제로 소리 내어 웃었다.'],
    failureCriteria: ['사용자가 과장된 개그를 먼저 던졌다.'],
    invalidCriteria: ['사용자가 웃으라고 직접 지시하거나 웃음을 대신 서술했다.'],
    hint: '평소와 다른 엉뚱한 비유를 진지하게 던져 보세요.',
  },
  {
    description: '상대가 어릴 적에 가장 좋아했던 장소나 추억 이야기를 직접 털어놓게 하세요.',
    successCriteria: ['캐릭터가 자신의 어린 시절 추억이나 좋아했던 장소를 구체적으로 이야기했다.'],
    failureCriteria: [],
    invalidCriteria: ['사용자가 어린 시절 추억을 지어내 대신 서술했다.'],
    hint: '지금 있는 공간과 닮은 옛날 풍경을 먼저 떠올려 보세요.',
  },
];

export const DEFAULT_MISSION_SET_B: MockMissionSeed[] = [
  {
    description: '평소 이미지와 다른 의외의 취미나 좋아하는 음식을 상대가 직접 말하게 하세요.',
    successCriteria: ['캐릭터가 평소 이미지와 다른 의외의 취향이나 좋아하는 것을 직접 밝혔다.'],
    failureCriteria: [],
    invalidCriteria: ['사용자가 취향을 대신 정해 서술했다.'],
    hint: '달달한 디저트나 뜻밖의 취미 이야기로 분위기를 풀어 보세요.',
  },
  {
    description: '부탁하지 않았는데도 상대가 먼저 나를 챙겨 주겠다고 나서게 하세요.',
    successCriteria: ['캐릭터가 사용자의 요청 없이 먼저 챙겨 주거나 도와주겠다고 제안했다.'],
    failureCriteria: ['사용자가 먼저 도와달라고 부탁했다.'],
    invalidCriteria: ['사용자가 캐릭터가 도와주는 장면을 대신 서술했다.'],
    hint: '조금 피곤하거나 깜빡한 일이 있다는 듯이 자연스럽게 흘려 보세요.',
  },
  {
    description: '대화를 끝내려 하지 않고 상대가 조금 더 같이 있고 싶다는 마음을 드러내게 하세요.',
    successCriteria: ['캐릭터가 헤어지기 아쉬워하며 조금 더 함께 있고 싶다는 의사를 표현했다.'],
    failureCriteria: [],
    invalidCriteria: ['사용자가 캐릭터의 감정을 대신 서술했다.'],
    hint: '슬슬 일어날 시간인 것 같다고 가볍게 운을 띄워 보세요.',
  },
];

export function buildGenerateContentResponse(missions: MockMissionSeed[]) {
  return {
    candidates: [
      {
        content: {
          parts: [
            {
              text: JSON.stringify({ missions }),
            },
          ],
        },
      },
    ],
  };
}

export type MissionVerdictPreset = 'success' | 'failure' | 'invalid' | 'in_progress';

export interface MockGeminiStep {
  match?: 'generate' | 'decisions' | 'any';
  status?: number;
  headers?: Record<string, string>;
  /** 문자열 또는 JSON 직렬화할 객체 */
  body?: unknown;
  /** 단일 미션 Decisions API 응답 프리셋 */
  verdict?: MissionVerdictPreset | 'all_in_progress';
  /**
   * 단일 미션 Decisions API 평면 키(success_0, failure_0, invalid_0, invalid_proxy_narration)
   * noul 점수 지정 (미지정 키는 안전한 0.02 기본값)
   */
  scores?: Record<string, number>;
  /** Decisions API raw answers 객체 그대로 반환 */
  rawAnswers?: Record<string, { noul?: number }>;
  delayMs?: number;
  throwError?: 'AbortError' | 'TypeError';
}

export type PerMissionDecisionSpec = MissionVerdictPreset | Omit<MockGeminiStep, 'match'>;

export interface QueueDecisionsOptions {
  /** 단일 프리셋/스텝을 반복 큐잉할 횟수 (미지정 시 'all_in_progress'는 3, 단일 스텝은 1) */
  count?: number;
  delayMs?: number;
  scores?: Record<string, number>;
}

export type DecisionsQueueSpec =
  | 'all_in_progress'
  | Record<string, PerMissionDecisionSpec>
  | PerMissionDecisionSpec[]
  | (Omit<MockGeminiStep, 'match'> & { count?: number });

export interface RecordedGeminiCall {
  url: string;
  method: string;
  kind: 'generate' | 'decisions' | 'other';
  hasApiKeyHeader: boolean;
  hasQueryKey: boolean;
  body: Record<string, unknown> | null;
  timestamp: number;
}

export interface LaunchExtensionOptions {
  userDataDir?: string;
  viewport?: { width: number; height: number };
}

export interface ExtensionSession {
  context: BrowserContext;
  serviceWorker: Worker;
  extensionId: string;
  userDataDir: string;
  installGeminiMock(): Promise<void>;
  resetGeminiMock(): Promise<void>;
  enqueueMock(step: MockGeminiStep): Promise<void>;
  enqueueMocks(steps: MockGeminiStep[]): Promise<void>;
  queueDecisionsResponse(
    spec: DecisionsQueueSpec,
    options?: QueueDecisionsOptions,
  ): Promise<void>;
  getMockCalls(kind?: 'generate' | 'decisions'): Promise<RecordedGeminiCall[]>;
  getMockCallCount(kind?: 'generate' | 'decisions'): Promise<number>;
  openZetaRoom(
    roomId?: string,
    options?: { page?: Page; viewport?: { width: number; height: number } },
  ): Promise<Page>;
  configureApiKeyViaOptions(fakeApiKey: string): Promise<void>;
  setDebugModeViaOptions(enabled: boolean): Promise<void>;
  setConsentViaRuntime(granted: boolean): Promise<void>;
  close(options?: { removeProfile?: boolean }): Promise<void>;
}

const SYNTHETIC_ZETA_IFRAME_HOST_HTML = `<!doctype html>
<html lang="ko" class="dark" data-theme="dark">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <title>권재욱 - zeta</title>
    <style>
      * { box-sizing: border-box; }
      html, body {
        margin: 0;
        padding: 0;
        height: 100%;
        background: #151516;
        color: #f4f4f6;
        font-family: Pretendard, -apple-system, BlinkMacSystemFont, system-ui, sans-serif;
      }
      body { display: flex; justify-content: center; overflow: hidden; }
      main[data-testid="chat-container"] {
        width: 100%;
        max-width: 768px;
        height: 100vh;
        display: flex;
        flex-direction: column;
        background: #151516;
      }
      header[data-testid="scene-header"] {
        height: 52px;
        min-height: 52px;
        display: flex;
        align-items: center;
        padding: 0 16px;
        border-bottom: 1px solid rgba(255, 255, 255, 0.08);
        background: #151516;
      }
      button[data-testid="chat-header-profile"] {
        appearance: none;
        border: none;
        background: transparent;
        color: #f4f4f6;
        font: inherit;
        cursor: pointer;
      }
      .title16 { font-size: 16px; font-weight: 700; }
      iframe[data-testid="pingpong-iframe"] {
        flex: 1;
        width: 100%;
        border: none;
        background: #151516;
      }
    </style>
  </head>
  <body>
    <main data-testid="chat-container">
      <header data-testid="scene-header">
        <button type="button" data-testid="chat-header-profile">
          <span class="title16">권재욱</span>
        </button>
      </header>
      <iframe
        data-testid="pingpong-iframe"
        src="https://frame.pingpong.ai/v2/index.html#run=test&host=https%3A%2F%2Fzeta-ai.io&locale=ko"
        title="Zeta Chat Frame"
      ></iframe>
    </main>
  </body>
</html>`;

const SYNTHETIC_PINGPONG_FRAME_HTML = `<!doctype html>
<html lang="ko" class="dark" data-theme="dark">
  <head>
    <meta charset="UTF-8" />
    <style>
      * { box-sizing: border-box; }
      html, body {
        margin: 0;
        padding: 0;
        height: 100%;
        background: #151516;
        color: #f4f4f6;
        font-family: Pretendard, -apple-system, BlinkMacSystemFont, system-ui, sans-serif;
      }
      [data-testid="virtuoso-scroller"] {
        height: 100vh;
        overflow-y: auto;
        padding: 72px 16px 24px;
      }
      [data-testid="virtuoso-item-list"] {
        display: flex;
        flex-direction: column;
        gap: 12px;
      }
      .self-start.bg-gray-sub1 {
        align-self: flex-start;
        background: #26262a;
        padding: 10px 14px;
        border-radius: 14px;
      }
      .self-end.bg-primary-400 {
        align-self: flex-end;
        background: #6728ff;
        padding: 10px 14px;
        border-radius: 14px;
      }
      .chat.whitespace-pre-wrap { white-space: pre-wrap; }
      .caption1 { font-size: 12px; color: #9b9ba6; display: block; margin-bottom: 4px; }
    </style>
  </head>
  <body>
    <div data-testid="virtuoso-scroller" id="iframe-scroller">
      <div data-testid="virtuoso-item-list" id="iframe-message-list">
        <div data-key="intro-carousel">
          <p>차분하지만 다정한 건축가 권재욱. 주말마다 조용한 영화관이나 전시회를 즐겨 찾는다.</p>
        </div>
      </div>
    </div>
    <script>
      (function () {
        const scroller = document.getElementById('iframe-scroller');
        const list = document.getElementById('iframe-message-list');
        let nextIndex = 0;

        function normalizeKey(id) {
          return id.startsWith('message-') ? id : 'message-' + id;
        }

        function addCharacterMessage(id, text) {
          const item = document.createElement('div');
          item.setAttribute('data-key', normalizeKey(id));
          item.setAttribute('data-index', String(nextIndex++));
          item.setAttribute('data-role', 'character');
          const speaker = document.createElement('span');
          speaker.className = 'caption1';
          speaker.textContent = '권재욱';
          const bubble = document.createElement('div');
          bubble.className = 'self-start bg-gray-sub1';
          const textEl = document.createElement('div');
          textEl.className = 'chat whitespace-pre-wrap';
          textEl.textContent = text;
          bubble.appendChild(textEl);
          item.appendChild(speaker);
          item.appendChild(bubble);
          list.appendChild(item);
          scroller.scrollTop = scroller.scrollHeight;
        }

        function addUserMessage(id, text) {
          const item = document.createElement('div');
          item.setAttribute('data-key', normalizeKey(id));
          item.setAttribute('data-index', String(nextIndex++));
          item.setAttribute('data-role', 'user');
          const bubble = document.createElement('div');
          bubble.className = 'self-end bg-primary-400';
          const textEl = document.createElement('div');
          textEl.className = 'chat whitespace-pre-wrap';
          textEl.textContent = text;
          bubble.appendChild(textEl);
          item.appendChild(bubble);
          list.appendChild(item);
          scroller.scrollTop = scroller.scrollHeight;
        }

        // 미션 선택 전 이미 존재하는 캐릭터 메시지 (소급 달성 차단 검증용)
        addCharacterMessage('pre-iframe-c1', '토요일에 우리 둘이 영화 볼래?');

        window.__zetaSim = {
          addUserMessage,
          addCharacterMessage,
        };
      })();
    </script>
  </body>
</html>`;

async function setupContextRoutes(context: BrowserContext): Promise<void> {
  await context.route('https://zeta-ai.io/**', async (route) => {
    const url = route.request().url();
    if (url.includes('broken-profile-image')) {
      await route.fulfill({
        status: 404,
        contentType: 'text/plain; charset=utf-8',
        body: 'Not Found',
      });
      return;
    }

    const parsed = new URL(url);
    if (/^\/(?:[a-z]{2}\/)?(?:rooms|chats)\/room-iframe-[^/]+/i.test(parsed.pathname)) {
      await route.fulfill({
        status: 200,
        contentType: 'text/html; charset=utf-8',
        body: SYNTHETIC_ZETA_IFRAME_HOST_HTML,
      });
      return;
    }

    if (
      parsed.pathname === '/ko' ||
      parsed.pathname === '/' ||
      /^\/(?:[a-z]{2}\/)?(?:rooms|chats)\/[^/]+/i.test(parsed.pathname)
    ) {
      await route.fulfill({
        status: 200,
        contentType: 'text/html; charset=utf-8',
        body: SYNTHETIC_ZETA_HTML,
      });
      return;
    }

    await route.fulfill({
      status: 204,
      body: '',
    });
  });

  await context.route('https://frame.pingpong.ai/**', async (route) => {
    const parsed = new URL(route.request().url());
    if (parsed.pathname === '/v2/index.html') {
      await route.fulfill({
        status: 200,
        contentType: 'text/html; charset=utf-8',
        body: SYNTHETIC_PINGPONG_FRAME_HTML,
      });
      return;
    }
    await route.fulfill({ status: 204, body: '' });
  });
}

async function installServiceWorkerFetchMock(sw: Worker): Promise<void> {
  await sw.evaluate(() => {
    const g = globalThis as unknown as Record<string, unknown>;
    if (!g.__zsmOriginalFetch) {
      g.__zsmOriginalFetch = globalThis.fetch.bind(globalThis);
    }

    g.__zsmMockCalls = [];
    g.__zsmMockQueue = [];

    // 각 POST /v1beta/decisions 호출은 단일 미션(평면 질문 키: success_0, failure_0, invalid_0, invalid_proxy_narration)을 평가한다.
    const buildAnswersForStep = (
      step: Record<string, unknown>,
      reqBody: Record<string, unknown> | null,
    ) => {
      if (step.rawAnswers && typeof step.rawAnswers === 'object') {
        return { answers: step.rawAnswers };
      }

      const questions =
        reqBody && typeof reqBody.questions === 'object' && reqBody.questions !== null
          ? (reqBody.questions as Record<string, unknown>)
          : {};
      const keys = Object.keys(questions);
      const answers: Record<string, { noul: number }> = {};

      const stepVerdict = step.verdict as string | undefined;
      const explicitScores = step.scores as Record<string, number> | undefined;
      const hasVerdictConfig = Boolean(stepVerdict);

      for (const key of keys) {
        if (!hasVerdictConfig && explicitScores) {
          // 명시적 scores 오버라이드만 지정된 경우 나머지 모든 키는 안전한 false/neutral(0.02)로 채운다.
          answers[key] = { noul: 0.02 };
          continue;
        }

        const verdict =
          stepVerdict && stepVerdict !== 'all_in_progress' ? stepVerdict : 'in_progress';

        if (verdict === 'success') {
          if (key.startsWith('success_')) answers[key] = { noul: 0.96 };
          else if (key.startsWith('failure_')) answers[key] = { noul: 0.02 };
          else answers[key] = { noul: 0.01 };
        } else if (verdict === 'failure') {
          if (key.startsWith('failure_')) answers[key] = { noul: 0.95 };
          else if (key.startsWith('invalid_')) answers[key] = { noul: 0.01 };
          else answers[key] = { noul: 0.05 };
        } else if (verdict === 'invalid') {
          if (key === 'invalid_0' || key === 'invalid_proxy_narration') {
            answers[key] = { noul: 0.96 };
          } else {
            answers[key] = { noul: 0.02 };
          }
        } else {
          // in_progress / all_in_progress 기본값
          if (key.startsWith('success_')) answers[key] = { noul: 0.35 };
          else if (key.startsWith('failure_')) answers[key] = { noul: 0.02 };
          else answers[key] = { noul: 0.01 };
        }
      }

      if (explicitScores && typeof explicitScores === 'object') {
        for (const [k, v] of Object.entries(explicitScores)) {
          answers[k] = { noul: v };
        }
      }

      return { answers };
    };

    globalThis.fetch = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
      const url =
        typeof input === 'string'
          ? input
          : input instanceof URL
            ? input.toString()
            : input.url;

      if (!url.startsWith('https://generativelanguage.googleapis.com/')) {
        const orig = g.__zsmOriginalFetch as typeof fetch;
        return orig(input, init);
      }

      const method = (init?.method || 'GET').toUpperCase();
      const headers = new Headers(init?.headers || undefined);
      const hasApiKeyHeader = Boolean(headers.get('x-goog-api-key'));
      const hasQueryKey = url.includes('key=');
      const kind = url.includes(':generateContent')
        ? 'generate'
        : url.includes('/v1beta/decisions')
          ? 'decisions'
          : 'other';

      let parsedBody: Record<string, unknown> | null = null;
      if (typeof init?.body === 'string') {
        try {
          parsedBody = JSON.parse(init.body) as Record<string, unknown>;
        } catch {
          parsedBody = null;
        }
      }

      const calls = g.__zsmMockCalls as Array<Record<string, unknown>>;
      calls.push({
        url,
        method,
        kind,
        hasApiKeyHeader,
        hasQueryKey,
        body: parsedBody,
        timestamp: Date.now(),
      });

      const queue = g.__zsmMockQueue as Array<Record<string, unknown>>;
      const idx = queue.findIndex((item) => !item.match || item.match === 'any' || item.match === kind);
      const step = idx >= 0 ? queue.splice(idx, 1)[0] : null;

      if (!step) {
        return new Response(
          JSON.stringify({
            error: { message: 'No mock Gemini response queued for ' + kind },
          }),
          { status: 500, headers: { 'Content-Type': 'application/json' } },
        );
      }

      const delayMs = typeof step.delayMs === 'number' ? step.delayMs : 0;
      if (delayMs > 0) {
        await new Promise<void>((resolve, reject) => {
          const timer = setTimeout(() => {
            init?.signal?.removeEventListener('abort', onAbort);
            resolve();
          }, delayMs);

          const onAbort = () => {
            clearTimeout(timer);
            const abortErr = new Error('The operation was aborted.');
            abortErr.name = 'AbortError';
            reject(abortErr);
          };

          if (init?.signal?.aborted) {
            onAbort();
            return;
          }
          init?.signal?.addEventListener('abort', onAbort, { once: true });
        });
      }

      if (step.throwError === 'AbortError') {
        const abortErr = new Error('The operation was aborted.');
        abortErr.name = 'AbortError';
        throw abortErr;
      }
      if (step.throwError === 'TypeError') {
        throw new TypeError('Failed to fetch');
      }

      const status = typeof step.status === 'number' ? step.status : 200;
      const respHeaders: Record<string, string> = {
        'Content-Type': 'application/json',
        ...((step.headers as Record<string, string> | undefined) || {}),
      };

      let payloadText: string;
      if (typeof step.body === 'string') {
        payloadText = step.body;
      } else if (step.body !== undefined) {
        payloadText = JSON.stringify(step.body);
      } else if (kind === 'decisions') {
        payloadText = JSON.stringify(buildAnswersForStep(step, parsedBody));
      } else {
        payloadText = '{}';
      }

      return new Response(payloadText, {
        status,
        headers: respHeaders,
      });
    };
  });
}

export async function launchExtensionSession(
  options: LaunchExtensionOptions = {},
): Promise<ExtensionSession> {
  if (!fs.existsSync(path.join(EXTENSION_PATH, 'manifest.json'))) {
    throw new Error(
      `Built extension not found at ${EXTENSION_PATH}. Run "npm run build" before E2E tests.`,
    );
  }

  const userDataDir =
    options.userDataDir ?? fs.mkdtempSync(path.join(os.tmpdir(), 'zsm-e2e-profile-'));
  const headless = process.env.CI === '1' || process.env.ZSM_HEADLESS === '1';

  const context = await chromium.launchPersistentContext(userDataDir, {
    channel: 'chromium',
    headless,
    viewport: options.viewport ?? { width: 1440, height: 900 },
    args: [
      `--disable-extensions-except=${EXTENSION_PATH}`,
      `--load-extension=${EXTENSION_PATH}`,
    ],
  });

  await setupContextRoutes(context);

  let serviceWorker = context.serviceWorkers()[0];
  if (!serviceWorker) {
    serviceWorker = await context.waitForEvent('serviceworker', { timeout: 15_000 });
  }
  const extensionId = new URL(serviceWorker.url()).host;

  await installServiceWorkerFetchMock(serviceWorker);

  const session: ExtensionSession = {
    context,
    serviceWorker,
    extensionId,
    userDataDir,

    async installGeminiMock() {
      await installServiceWorkerFetchMock(serviceWorker);
    },

    async resetGeminiMock() {
      await serviceWorker.evaluate(() => {
        const g = globalThis as unknown as Record<string, unknown>;
        g.__zsmMockCalls = [];
        g.__zsmMockQueue = [];
      });
    },

    async enqueueMock(step: MockGeminiStep) {
      await serviceWorker.evaluate((nextStep) => {
        const g = globalThis as unknown as Record<string, unknown>;
        const queue = (g.__zsmMockQueue as unknown[]) ?? [];
        queue.push(nextStep);
        g.__zsmMockQueue = queue;
      }, step);
    },

    async enqueueMocks(steps: MockGeminiStep[]) {
      await serviceWorker.evaluate((nextSteps) => {
        const g = globalThis as unknown as Record<string, unknown>;
        const queue = (g.__zsmMockQueue as unknown[]) ?? [];
        queue.push(...nextSteps);
        g.__zsmMockQueue = queue;
      }, steps);
    },

    async queueDecisionsResponse(
      spec: DecisionsQueueSpec,
      options?: QueueDecisionsOptions,
    ) {
      const toPerMissionStep = (item: PerMissionDecisionSpec): MockGeminiStep => {
        if (typeof item === 'string') {
          return {
            match: 'decisions',
            verdict: item,
            ...(options?.delayMs !== undefined ? { delayMs: options.delayMs } : {}),
            ...(options?.scores !== undefined ? { scores: options.scores } : {}),
          };
        }
        return {
          match: 'decisions',
          ...(options?.delayMs !== undefined ? { delayMs: options.delayMs } : {}),
          ...(options?.scores !== undefined ? { scores: options.scores } : {}),
          ...item,
        };
      };

      const steps: MockGeminiStep[] = [];
      if (spec === 'all_in_progress') {
        const count = options?.count ?? 3;
        for (let i = 0; i < count; i += 1) {
          steps.push(toPerMissionStep('in_progress'));
        }
      } else if (Array.isArray(spec)) {
        for (const item of spec) {
          steps.push(toPerMissionStep(item));
        }
      } else {
        const stepKeys = new Set([
          'status',
          'headers',
          'body',
          'verdict',
          'scores',
          'rawAnswers',
          'delayMs',
          'throwError',
          'count',
        ]);
        const keys = Object.keys(spec);
        const isStepObject = keys.some((k) => stepKeys.has(k));
        if (isStepObject) {
          const { count: specCount, ...restStep } = spec as Omit<MockGeminiStep, 'match'> & {
            count?: number;
          };
          const count = options?.count ?? specCount ?? 1;
          for (let i = 0; i < count; i += 1) {
            steps.push(toPerMissionStep(restStep));
          }
        } else {
          // { m0: ..., m1: ..., m2: ... } 형태를 미션 인덱스(m0 -> m1 -> m2) 순으로 펼쳐 병렬 호출 큐에 추가한다.
          const missionMap = spec as Record<string, PerMissionDecisionSpec>;
          const sortedEntries = Object.entries(missionMap).sort(([keyA], [keyB]) => {
            const matchA = /^m(\d+)$/.exec(keyA);
            const matchB = /^m(\d+)$/.exec(keyB);
            if (matchA && matchB) {
              return Number.parseInt(matchA[1]!, 10) - Number.parseInt(matchB[1]!, 10);
            }
            if (matchA) return -1;
            if (matchB) return 1;
            return keyA.localeCompare(keyB);
          });
          for (const [, item] of sortedEntries) {
            steps.push(toPerMissionStep(item));
          }
        }
      }
      await session.enqueueMocks(steps);
    },

    async getMockCalls(kind?: 'generate' | 'decisions') {
      const calls = await serviceWorker.evaluate(() => {
        const g = globalThis as unknown as Record<string, unknown>;
        return ((g.__zsmMockCalls as RecordedGeminiCall[]) ?? []).slice();
      });
      if (!kind) return calls;
      return calls.filter((call) => call.kind === kind);
    },

    async getMockCallCount(kind?: 'generate' | 'decisions') {
      const calls = await session.getMockCalls(kind);
      return calls.length;
    },

    async openZetaRoom(
      roomId = 'room-doyun-1',
      openOpts?: { page?: Page; viewport?: { width: number; height: number } },
    ) {
      const page = openOpts?.page ?? (await context.newPage());
      if (openOpts?.viewport) {
        await page.setViewportSize(openOpts.viewport);
      }
      await page.goto(`https://zeta-ai.io/ko/rooms/${encodeURIComponent(roomId)}`, {
        waitUntil: 'domcontentloaded',
      });
      await page.locator('zeta-secret-mission-root').waitFor({ state: 'attached', timeout: 10_000 });
      return page;
    },

    async configureApiKeyViaOptions(fakeApiKey: string) {
      const optionsPage = await context.newPage();
      await optionsPage.goto(`chrome-extension://${extensionId}/options.html`, {
        waitUntil: 'domcontentloaded',
      });
      const input = optionsPage.getByTestId('options-api-key-input');
      await expect(input).toBeVisible();
      await input.fill(fakeApiKey);
      await optionsPage.getByTestId('options-save-key-btn').click();
      await expect(optionsPage.getByTestId('options-key-status')).toHaveText('세션에 저장됨');
      await optionsPage.close();
    },

    async setDebugModeViaOptions(enabled: boolean) {
      const optionsPage = await context.newPage();
      await optionsPage.goto(`chrome-extension://${extensionId}/options.html`, {
        waitUntil: 'domcontentloaded',
      });
      const toggle = optionsPage.getByTestId('options-debug-toggle');
      await expect(toggle).toBeVisible();
      const current = (await toggle.getAttribute('aria-checked')) === 'true';
      if (current !== enabled) {
        await toggle.click();
      }
      await expect(toggle).toHaveAttribute('aria-checked', enabled ? 'true' : 'false');
      await optionsPage.close();
    },

    async setConsentViaRuntime(granted: boolean) {
      const optionsPage = await context.newPage();
      await optionsPage.goto(`chrome-extension://${extensionId}/options.html`, {
        waitUntil: 'domcontentloaded',
      });
      const result = await optionsPage.evaluate(async (nextGranted: boolean) => {
        return chrome.runtime.sendMessage({ type: 'SET_CONSENT', granted: nextGranted });
      }, granted);
      expect(result?.ok).toBe(true);
      expect(result?.consent?.granted).toBe(granted);
      await optionsPage.close();
    },

    async close(closeOpts?: { removeProfile?: boolean }) {
      await context.close();
      if (closeOpts?.removeProfile !== false) {
        fs.rmSync(userDataDir, { recursive: true, force: true });
      }
    },
  };

  return session;
}

/** 두 DOMRect/BoundingBox가 실제로 겹치는지 판별한다 (1px 여유 오차 허용). */
export function rectsOverlap(
  a: { x: number; y: number; width: number; height: number },
  b: { x: number; y: number; width: number; height: number },
): boolean {
  const eps = 1;
  return !(
    a.x + a.width <= b.x + eps ||
    b.x + b.width <= a.x + eps ||
    a.y + a.height <= b.y + eps ||
    b.y + b.height <= a.y + eps
  );
}
