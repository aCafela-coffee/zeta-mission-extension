# Zeta Mission

제타([zeta-ai.io](https://zeta-ai.io)) 채팅방에서 대화를 어떻게 이어 갈지 막힐 때, 대화 방향 힌트가 될 미션 3가지를 동시에 제안하고 달성 순간을 기념 카드로 남겨 주는 Chrome 확장 프로그램(Manifest V3)입니다.

제타 채팅창에 프롬프트나 미션을 주입하지 않으며, 사용자를 대신해 메시지를 작성하거나 전송하지 않습니다.

## 주요 기능

- **최소 면적 진입 버튼과 팝오버**: 채팅방 우측 상단에 작은 **미션** 버튼 1개만 배치해 제타 메뉴·입력창·스크롤을 가리지 않습니다. 클릭 시 `미션`과 `기록` 탭으로 구성된 팝오버가 열립니다.
- **맞춤 미션 3종 동시 제안 및 재생성 (`gemini-4-hydrogen`)**: 캐릭터 공개 정보와 최근 대화 맥락으로 서로 다른 전개의 미션 3개를 생성해 별도 선택 없이 동시에 활성화합니다. 마음에 들지 않는 미션은 카드별 **재생성** 또는 **전체 재생성**으로 교체할 수 있습니다.
- **캐릭터 답변 자동 판정 (`gemini-decision-2`, Decisions API)**: 캐릭터의 답변이 완료되면 활성화된 각 미션의 시작 경계 이후 대화와 판정 기준만 독립적으로 담아 Decisions API를 병렬 호출합니다. 미션 간 문맥 간섭과 대리 서술·OOC 우회, 생성 전 대화의 소급 달성을 차단하며, 메시지 수정·삭제·재생성 시 판정과 턴 수를 자동 정정합니다.
- **달성 기록 및 디버그 모드**: `기록` 탭에서 달성한 답변·시각·소요 턴을 모아 보고 개별 삭제할 수 있습니다. 설정에서 디버그 모드를 켜면 팝오버에 `디버그` 탭이 추가되어 관찰된 메시지·판정 로그 확인과 즉시 재판정, 진단 JSON 복사를 사용할 수 있습니다.
- **최초 실행 동의 및 세션 키 관리**: 첫 실행 시 외부 API 전송 안내 후 동의를 받으며, Gemini API 키는 설정 화면에서만 입력하고 브라우저를 종료하면 자동으로 초기화됩니다.

## 설치 · 빌드 · 실행 방법

Node.js 22 이상과 `pnpm`이 필요합니다.

```bash
# 의존성 설치
pnpm install

# 프로덕션 Chrome MV3 빌드 (.output/chrome-mv3)
pnpm build

# 개발 모드 실행 (선택)
pnpm dev
```

### Chrome에서 로드하고 실행하기

1. Chrome 주소창에 `chrome://extensions`를 입력하고 우측 상단 **개발자 모드**를 켭니다.
2. **압축해제된 확장 프로그램을 로드합니다**를 클릭해 `.output/chrome-mv3` 폴더를 선택합니다.
3. 확장 아이콘 클릭 → **설정 열기**(또는 채팅방 안내 링크)로 설정 화면을 열고 Google Gemini API 키를 저장합니다.
4. `https://zeta-ai.io` 채팅방에 들어가 우측 상단 **미션** 버튼을 눌러 시작합니다.

## 테스트 및 보안 검사

API 키 없이도 타입 검사, 단위 테스트, 번들 보안 검사, 모의 페이지 기반 Playwright Chromium E2E 테스트를 모두 실행할 수 있습니다. E2E 테스트는 실제 확장 로드를 위해 화면을 표시하는 headed Chromium으로 실행되며, 처음 실행할 때는 `pnpm exec playwright install chromium`이 필요합니다.

```bash
# 타입 검사
pnpm typecheck

# 단위 테스트 (DOM 재조정, 미션 상태 전이·판정 규칙, Gemini 클라이언트, 스토리지 가드)
pnpm test:unit

# 가짜 카나리아 키 빌드 및 번들 누출·최소 권한 검사
pnpm check:leak

# Playwright Chromium 확장 E2E 테스트 (모의 채팅방·iframe 릴레이·UI·디버그 흐름)
pnpm build && pnpm test:e2e
```

### 실 API 검증 (선택)

실제 Gemini API 연동 검증은 `.env.example`을 `.env.local`로 복사해 `GEMINI_API_KEY`를 설정한 뒤 별도 명령으로 실행합니다.

```bash
pnpm test:live-api
```

## 프로젝트 구조

```text
src/
├── shared/      # 모델명·임계값 설정, 공통 도메인 타입, 확장 메시지 프로토콜
├── dom/         # 제타·채팅 iframe 선택자, 가상 스크롤 타임라인 재조정, DOM 어댑터
├── core/        # 후보 검증, Decisions API 판정 규칙, 턴 계산, 방별 미션 상태 리듀서
├── background/  # 스토리지 격리(세션/로컬) 및 Gemini 생성·Decisions API 클라이언트
└── ui/          # Shadow DOM 전용 스타일·포커스 트랩·컴포넌트 및 팝오버 앱

entrypoints/
├── background.ts              # MV3 Service Worker (동의·키 게이트, API 호출, 프레임 중계)
├── content.tsx                # zeta-ai.io Top-frame Shadow DOM UI 진입점
├── frame-observer.content.ts  # frame.pingpong.ai 채팅 iframe DOM 관찰 진입점
├── options/                   # 확장 설정 페이지 (API 키 관리, 디버그 모드, 기록 관리)
└── popup/                     # 확장 툴바 팝업 (현재 상태 요약 및 설정 바로가기)
```

## 보안 및 데이터 처리

- **최소 권한**: `storage` 권한과 `zeta-ai.io`, `frame.pingpong.ai`, `generativelanguage.googleapis.com` 호스트 권한만 요청합니다.
- **세션 키 격리**: API 키는 확장 설정 페이지에서만 입력·삭제하며 세션 스토리지에만 보관하고 Content Script에는 전달하지 않습니다.
- **Background 전용 API 호출**: 모든 Gemini 요청은 동의와 API 키가 확인된 경우에만 Background Service Worker에서 `x-goog-api-key` 헤더로 전송합니다.
- **최소 로컬 저장**: 로컬 스토리지에는 동의 여부, 디버그 설정, 방별 진행 상태와 달성 기록만 저장하며 전체 대화 원문이나 인증 정보는 저장하지 않습니다.

## 알려진 제약

- **제타 DOM 구조 변경 의존성**: `zeta-ai.io` 및 내부 채팅 iframe(`frame.pingpong.ai`)의 선택자나 마크업이 변경되면 `src/dom/selectors.ts`와 `src/dom/zetaAdapter.ts`의 어댑터를 갱신해야 합니다.
- **판정 문맥 상한 및 가상 스크롤 제약**: 자동 판정은 미션별로 각자의 시작 경계 이후 대화 중 최신 확정 답변 기준 최대 40개 메시지·49,800자 범위 내 연속 문맥만 독립 전송하며, 가상 스크롤로 미션 시작 이후 필수 문맥이나 직전 사용자 메시지가 DOM에서 누락된 경우 판정을 보류했다가 문맥이 복구되면 재판정합니다.
- **로그인 전용 메시지 편집·재생성 UI**: 메시지 수정·삭제·재생성 정정 로직은 단위·E2E 테스트로 검증했으나, 실제 제타 로그인 계정에서만 노출되는 메시지 편집·삭제·재생성 스와이프 UI는 로그인 환경에서 수동 확인이 필요합니다.
