/**
 * 제타(zeta-ai.io) 호스트 페이지와 채팅 iframe(frame.pingpong.ai),
 * 그리고 합성 테스트 픽스처의 DOM 선택자를 한곳에서 관리한다.
 * 사이트 구조가 바뀌면 이 파일과 어댑터만 수정하면 된다.
 */
export const ZETA_SELECTORS = {
  // 호스트 페이지 (zeta-ai.io)
  HOST_SCENE_HEADER: '[data-testid="scene-header"]',
  HOST_HEADER: '[data-testid="scene-header"], [data-zsm-header], header',
  HOST_PROFILE_BUTTON: '[data-testid="chat-header-profile"], [data-zsm-character-name]',
  HOST_PROFILE_TITLE: 'span.title16, h1, h2',
  HOST_CHAT_COLUMN:
    'iframe[src*="frame.pingpong.ai"], [data-testid="chat-container"], [data-zsm-chat-column], main',

  // 채팅 메시지 목록 (frame.pingpong.ai 및 합성 페이지)
  // 실제 제타는 사용자 메시지에 data-key="message-...", 캐릭터 답변에 data-key="local-reply-..." 등을 사용한다.
  INTRO_ITEM: '[data-key="intro-carousel"], [data-testid="intro-carousel"], [data-zsm-intro]',
  MESSAGE_ITEMS:
    '[data-key^="message-"], [data-key^="local-reply-"], [data-key^="local-"], [data-index][data-key], [data-message-id], [data-zsm-message]',
  SWIPER_SLIDE: '.swiper-slide',
  ACTIVE_SWIPER_SLIDE: '.swiper-slide-active',
  INNER_MESSAGE_ID: '[id^="message-"]',
  MESSAGE_TEXT:
    '.chat.whitespace-pre-wrap, [data-testid="message-text"], [data-zsm-message-text], .whitespace-pre-wrap',
  SPEAKER_NAME: 'span.caption1, [data-testid="speaker-name"], [data-zsm-speaker-name]',
  CHARACTER_AVATAR:
    'img[alt][src*="profile-image"], img[src*="profile-image"], img[data-testid="character-avatar"], img[data-zsm-avatar]',

  // 역할 판별 보조 선택자
  EXPLICIT_ROLE: '[data-role]',
  CHARACTER_BUBBLE: '.self-start, .bg-gray-sub1',
  USER_BUBBLE:
    '.bg-bubble-user, .self-end, .items-end, .justify-end, .bg-primary-400, .bg-primary-500, .rounded-l-xl',
  NARRATOR_BUBBLE:
    '.bg-gray-main .text-gray-200, .bg-gray-main.text-gray-200, .bg-gray-main .chat, [data-testid="narrator-message"]',

  // 스트리밍 신호 (일반 스켈레톤/배지의 .animate-pulse 오탐을 막기 위해 전용 신호만 허용)
  STOP_BUTTON:
    '[data-testid="chat-stop-button"], button[aria-label*="Stop"], button[aria-label*="stop"], button[aria-label*="중단"], button[aria-label*="멈춤"]',
  STREAMING_ATTR: '[data-streaming="true"]',
  STREAMING_LOADER:
    '[data-testid="streaming-indicator"], [data-testid="typing-indicator"], .streaming-cursor, .animate-bounce, .animate-spin, [role="progressbar"]',
  DISABLED_SEND_BUTTON:
    '[data-testid="chat-send-button"][disabled], button[type="submit"][disabled], button[aria-label*="Send"][disabled], button[aria-label*="전송"][disabled]',

  // 재생성(변형) 표시
  VARIANT_INDICATOR: '[data-testid="message-variant"], [data-variant], [data-zsm-variant]',

  // 가상 스크롤 컨테이너 및 스페이서
  SCROLL_CONTAINER:
    '[data-testid="virtuoso-scroller"], [data-virtuoso-scroller], [data-testid="chat-scroll-container"], [data-zsm-scroll-container]',
  VIRTUAL_ITEM_LIST:
    '[data-testid="virtuoso-item-list"], [data-testid="virtuoso-top-item-list"]',
  VIRTUAL_SPACER: '[data-virtual-spacer="true"]',

  // 본문 추출 시 제외할 보조 UI 요소
  EXCLUDED_TEXT_NODES:
    'button, [role="button"], span.caption1, [data-testid="speaker-name"], [data-zsm-speaker-name], [data-testid="message-variant"], [data-zsm-variant], [aria-hidden="true"]',
} as const;

/** 재생성 변형 배지(예: "2/2", "1 / 3") 정규식 */
export const VARIANT_LABEL_PATTERN = /^(\d+)\s*\/\s*(\d+)$/;

/** 제타 채팅방 URL 경로 패턴 (/ko/rooms/{id}, /rooms/{id}, /chats/{id} 등) */
export const ZETA_ROOM_PATH_PATTERN =
  /^\/(?:[a-z]{2}(?:-[a-z]{2})?\/)?(?:rooms|chats)\/([^/?#]+)(?:\/|$)/i;
