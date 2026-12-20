import { DOM_TIMING } from '../shared/config';
import type {
  ChatObservationSnapshot,
  MessageRole,
  ObservedMessage,
  RoomContext,
  ThemeMode,
} from '../shared/types';
import {
  VARIANT_LABEL_PATTERN,
  ZETA_ROOM_PATH_PATTERN,
  ZETA_SELECTORS,
} from './selectors';
import {
  hashText,
  reconcileTimeline,
  type DomMessageInput,
} from './timelineReconciler';

const MAX_PROFILE_TEXT_LENGTH = 600;
const NEAR_BOTTOM_THRESHOLD_PX = 120;
const DEFAULT_HEADER_BOTTOM_PX = 56;
const SCROLL_MOVE_EPSILON_PX = 2;
const MAX_SCENE_HEADER_COLUMN_WIDTH_PX = 900;
const MAX_CHAT_COLUMN_WIDTH_PX = 768;
/** 제타 스트리밍 중 전송 버튼이 비활성화된 상태에서 청크 간 침묵을 허용할 최대 보류 시간(ms) */
const MAX_DISABLED_SEND_HOLD_MS = 15_000;

export interface ZetaDomObserverOptions {
  source: 'top-frame' | 'pingpong-frame';
  doc?: Document;
  quiescenceMs?: number;
  onSnapshot: (snapshot: ChatObservationSnapshot) => void;
}

export interface ZetaDomObserver {
  start(): void;
  stop(): void;
  reset(roomId?: string): void;
  getSnapshot(): ChatObservationSnapshot;
}

interface ExtractedDomMessage {
  id: string;
  index: number;
  role: MessageRole;
  speakerName?: string;
  avatarUrl?: string;
  text: string;
  variantLabel?: string;
  hasElementStreamingSignal: boolean;
}

interface ActiveStreamState {
  messageId: string;
  lastTextHash: string;
  lastActivityAt: number;
}

/**
 * 제타 채팅방 URL(또는 합성 테스트 URL)에서 안정적인 방 ID를 추출한다.
 * 예: https://zeta-ai.io/ko/rooms/{uuid}, /rooms/{id}, /chats/{id}, http://localhost:4173/ko/rooms/{id}
 */
export function parseZetaRoomId(url: string): string | null {
  const trimmed = url.trim();
  if (!trimmed) {
    return null;
  }

  let pathname: string;
  try {
    const parsed = new URL(trimmed, 'https://zeta-ai.io');
    pathname = parsed.pathname;
  } catch {
    return null;
  }

  const match = ZETA_ROOM_PATH_PATTERN.exec(pathname);
  const rawId = match?.[1];
  if (!rawId) {
    return null;
  }

  try {
    const decoded = decodeURIComponent(rawId).trim();
    return decoded.length > 0 ? decoded : null;
  } catch {
    const fallback = rawId.trim();
    return fallback.length > 0 ? fallback : null;
  }
}

interface RgbColor {
  r: number;
  g: number;
  b: number;
  a: number;
}

function parseCssColor(value: string | null | undefined): RgbColor | null {
  if (!value) {
    return null;
  }
  const trimmed = value.trim().toLowerCase();
  if (!trimmed || trimmed === 'transparent') {
    return null;
  }

  const rgbaMatch =
    /^rgba?\(\s*(\d+(?:\.\d+)?)\s*,\s*(\d+(?:\.\d+)?)\s*,\s*(\d+(?:\.\d+)?)(?:\s*,\s*(\d+(?:\.\d+)?))?\s*\)$/.exec(
      trimmed,
    );
  if (rgbaMatch) {
    const r = Number(rgbaMatch[1]);
    const g = Number(rgbaMatch[2]);
    const b = Number(rgbaMatch[3]);
    const a = rgbaMatch[4] !== undefined ? Number(rgbaMatch[4]) : 1;
    if (Number.isFinite(r) && Number.isFinite(g) && Number.isFinite(b) && Number.isFinite(a)) {
      return { r, g, b, a };
    }
    return null;
  }

  const hexMatch = /^#([0-9a-f]{3}|[0-9a-f]{6})$/.exec(trimmed);
  if (hexMatch && hexMatch[1]) {
    const hex = hexMatch[1];
    if (hex.length === 3) {
      const r = parseInt(hex[0]! + hex[0]!, 16);
      const g = parseInt(hex[1]! + hex[1]!, 16);
      const b = parseInt(hex[2]! + hex[2]!, 16);
      return { r, g, b, a: 1 };
    }
    const r = parseInt(hex.slice(0, 2), 16);
    const g = parseInt(hex.slice(2, 4), 16);
    const b = parseInt(hex.slice(4, 6), 16);
    return { r, g, b, a: 1 };
  }

  return null;
}

function readExplicitTheme(el: Element | null | undefined): ThemeMode | null {
  if (!el) {
    return null;
  }

  const attrCandidates = ['data-theme', 'data-color-mode', 'data-mode'];
  for (const attr of attrCandidates) {
    const raw = el.getAttribute?.(attr)?.trim().toLowerCase();
    if (raw === 'light') return 'light';
    if (raw === 'dark') return 'dark';
  }

  const classList = el.classList;
  if (classList) {
    if (classList.contains('light') || classList.contains('theme-light')) {
      return 'light';
    }
    if (classList.contains('dark') || classList.contains('theme-dark')) {
      return 'dark';
    }
  }

  return null;
}

/**
 * 제타 페이지의 현재 테마(dark/light)를 감지한다.
 * 제타 기본 테마는 다크(#151516)이므로 판별 정보가 없으면 dark를 기본값으로 반환한다.
 */
export function detectThemeMode(doc?: Document): ThemeMode {
  const targetDoc = doc ?? (typeof document !== 'undefined' ? document : undefined);
  if (!targetDoc) {
    return 'dark';
  }

  const explicit =
    readExplicitTheme(targetDoc.documentElement) ?? readExplicitTheme(targetDoc.body);
  if (explicit) {
    return explicit;
  }

  const elements: Array<Element | null | undefined> = [
    targetDoc.body,
    targetDoc.documentElement,
  ];
  const view = targetDoc.defaultView;

  for (const el of elements) {
    if (!el) continue;
    let bgColor: string | undefined;
    if (view?.getComputedStyle) {
      bgColor = view.getComputedStyle(el).backgroundColor;
    } else if ('style' in el) {
      bgColor = (el as HTMLElement).style?.backgroundColor;
    }
    const parsed = parseCssColor(bgColor);
    if (parsed && parsed.a > 0) {
      const luminance = (0.2126 * parsed.r + 0.7152 * parsed.g + 0.0722 * parsed.b) / 255;
      return luminance >= 0.55 ? 'light' : 'dark';
    }
  }

  return 'dark';
}

function normalizeMultilineText(raw: string): string {
  return raw
    .replace(/\r\n/g, '\n')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n[ \t]+/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function cleanDocumentTitle(title: string | undefined): string | null {
  if (!title) return null;
  const cleaned = title
    .replace(/\s*[-|·]\s*zeta.*$/i, '')
    .replace(/\s*[-|·]\s*제타.*$/i, '')
    .trim();
  return cleaned.length > 0 ? cleaned : null;
}

function extractIntroProfileText(doc: Document): string | undefined {
  const introEl = doc.querySelector?.(ZETA_SELECTORS.INTRO_ITEM);
  if (!introEl) {
    return undefined;
  }
  const text = normalizeMultilineText(extractElementText(introEl, true));
  if (!text) {
    return undefined;
  }
  return text.length > MAX_PROFILE_TEXT_LENGTH
    ? `${text.slice(0, MAX_PROFILE_TEXT_LENGTH).trim()}…`
    : text;
}

function readImageSrc(img: Element | null | undefined): string | undefined {
  if (!img) return undefined;
  const currentSrc = (img as HTMLImageElement).currentSrc;
  const attrSrc = img.getAttribute?.('src') ?? undefined;
  const candidate = (currentSrc || attrSrc || '').trim();
  return candidate.length > 0 ? candidate : undefined;
}

/**
 * 제타 호스트 페이지에서 방 ID, 캐릭터명, 아바타, 인트로 프로필, 테마 및 레이아웃 좌표를 추출한다.
 */
export function extractHostRoomContext(doc?: Document, url?: string): RoomContext | null {
  const targetDoc = doc ?? (typeof document !== 'undefined' ? document : undefined);
  const resolvedUrl = url ?? targetDoc?.location?.href ?? '';
  const roomId = parseZetaRoomId(resolvedUrl);
  if (!roomId) {
    return null;
  }

  if (!targetDoc) {
    return {
      roomId,
      characterName: '캐릭터',
      theme: 'dark',
      headerBottomPx: DEFAULT_HEADER_BOTTOM_PX,
    };
  }

  const profileBtn = targetDoc.querySelector?.(ZETA_SELECTORS.HOST_PROFILE_BUTTON);
  const sceneHeaderEl = targetDoc.querySelector?.(ZETA_SELECTORS.HOST_SCENE_HEADER);
  const headerEl = sceneHeaderEl ?? targetDoc.querySelector?.(ZETA_SELECTORS.HOST_HEADER);

  let characterName =
    profileBtn?.querySelector?.(ZETA_SELECTORS.HOST_PROFILE_TITLE)?.textContent?.trim() ||
    profileBtn?.textContent?.trim() ||
    headerEl?.querySelector?.(ZETA_SELECTORS.HOST_PROFILE_TITLE)?.textContent?.trim() ||
    cleanDocumentTitle(targetDoc.title) ||
    '캐릭터';

  characterName = normalizeMultilineText(characterName).split('\n')[0]?.trim() || '캐릭터';

  const avatarImg =
    profileBtn?.querySelector?.('img') ??
    headerEl?.querySelector?.('img') ??
    targetDoc.querySelector?.(ZETA_SELECTORS.CHARACTER_AVATAR);
  const characterAvatarUrl = readImageSrc(avatarImg);

  const characterProfile = extractIntroProfileText(targetDoc);
  const theme = detectThemeMode(targetDoc);

  let headerBottomPx = DEFAULT_HEADER_BOTTOM_PX;
  const headerRect = headerEl?.getBoundingClientRect?.();
  const hasVisibleHeaderHeight =
    headerRect !== undefined &&
    (headerRect.height === undefined ||
      (Number.isFinite(headerRect.height) && headerRect.height > 0));
  if (
    headerRect &&
    hasVisibleHeaderHeight &&
    Number.isFinite(headerRect.bottom) &&
    headerRect.bottom > 0
  ) {
    headerBottomPx = Math.round(headerRect.bottom);
  }

  // 넓은 창에서는 scene-header가 중앙 채팅 컬럼(예: 768px) 경계를 정확히 반영하므로 우선 사용한다.
  let chatColumnRect: RoomContext['chatColumnRect'];
  const sceneHeaderRect = sceneHeaderEl?.getBoundingClientRect?.();
  if (
    sceneHeaderRect &&
    Number.isFinite(sceneHeaderRect.left) &&
    Number.isFinite(sceneHeaderRect.width) &&
    sceneHeaderRect.width > 0 &&
    sceneHeaderRect.width <= MAX_SCENE_HEADER_COLUMN_WIDTH_PX
  ) {
    chatColumnRect = {
      left: Math.round(sceneHeaderRect.left),
      width: Math.round(sceneHeaderRect.width),
    };
  } else {
    const columnEl = targetDoc.querySelector?.(ZETA_SELECTORS.HOST_CHAT_COLUMN);
    const columnRect = columnEl?.getBoundingClientRect?.();
    if (
      columnRect &&
      Number.isFinite(columnRect.left) &&
      Number.isFinite(columnRect.width) &&
      columnRect.width > 0
    ) {
      const clampedWidth = Math.min(Math.round(columnRect.width), MAX_CHAT_COLUMN_WIDTH_PX);
      const centeredLeft = Math.round(columnRect.left + (columnRect.width - clampedWidth) / 2);
      chatColumnRect = {
        left: centeredLeft,
        width: clampedWidth,
      };
    } else if (
      sceneHeaderRect &&
      Number.isFinite(sceneHeaderRect.left) &&
      Number.isFinite(sceneHeaderRect.width) &&
      sceneHeaderRect.width > 0
    ) {
      const clampedWidth = Math.min(Math.round(sceneHeaderRect.width), MAX_CHAT_COLUMN_WIDTH_PX);
      const centeredLeft = Math.round(
        sceneHeaderRect.left + (sceneHeaderRect.width - clampedWidth) / 2,
      );
      chatColumnRect = {
        left: centeredLeft,
        width: clampedWidth,
      };
    }
  }

  return {
    roomId,
    characterName,
    characterAvatarUrl,
    characterProfile,
    theme,
    headerBottomPx,
    chatColumnRect,
  };
}

function isElementVisible(el: Element | null | undefined, doc: Document): boolean {
  if (!el) return false;
  if (el.getAttribute?.('hidden') !== null && el.getAttribute?.('hidden') !== undefined) {
    return false;
  }
  if (el.getAttribute?.('aria-hidden') === 'true') {
    return false;
  }

  const view = doc.defaultView;
  if (view?.getComputedStyle) {
    const style = view.getComputedStyle(el);
    if (style.display === 'none' || style.visibility === 'hidden' || style.opacity === '0') {
      return false;
    }
  } else if ('style' in el) {
    const inlineStyle = (el as HTMLElement).style;
    if (inlineStyle?.display === 'none' || inlineStyle?.visibility === 'hidden') {
      return false;
    }
  }
  return true;
}

const BLOCK_TAG_NAMES = new Set(['P', 'DIV', 'LI', 'BLOCKQUOTE', 'SECTION', 'ARTICLE']);

function extractElementText(root: Element, excludeUiNoise: boolean): string {
  const parts: string[] = [];

  const visit = (node: Node, isRoot: boolean) => {
    if (node.nodeType === 3) {
      // TEXT_NODE
      parts.push(node.nodeValue ?? '');
      return;
    }

    if (node.nodeType !== 1) {
      return;
    }

    const el = node as Element;
    const tag = el.tagName?.toUpperCase() ?? '';
    if (tag === 'SCRIPT' || tag === 'STYLE' || tag === 'NOSCRIPT') {
      return;
    }

    if (!isRoot && excludeUiNoise && el.matches?.(ZETA_SELECTORS.EXCLUDED_TEXT_NODES)) {
      return;
    }

    if (tag === 'BR') {
      parts.push('\n');
      return;
    }

    const isBlock = !isRoot && BLOCK_TAG_NAMES.has(tag);
    if (isBlock && parts.length > 0 && !parts[parts.length - 1]?.endsWith('\n')) {
      parts.push('\n');
    }

    const childNodes = el.childNodes;
    if (childNodes && childNodes.length > 0) {
      for (let i = 0; i < childNodes.length; i += 1) {
        const child = childNodes[i];
        if (child) {
          visit(child, false);
        }
      }
    } else if (typeof el.textContent === 'string') {
      parts.push(el.textContent);
    }

    if (isBlock && parts.length > 0 && !parts[parts.length - 1]?.endsWith('\n')) {
      parts.push('\n');
    }
  };

  visit(root, true);
  return normalizeMultilineText(parts.join(''));
}

function parseExplicitRole(raw: string | null | undefined): MessageRole | null {
  if (!raw) return null;
  const normalized = raw.trim().toLowerCase();
  if (normalized === 'user' || normalized === 'character' || normalized === 'narrator') {
    return normalized;
  }
  return null;
}

function matchesOrContains(el: Element, selector: string): boolean {
  return Boolean(el.matches?.(selector) || el.querySelector?.(selector));
}

function detectMessageRole(el: Element): MessageRole {
  const selfRole = parseExplicitRole(el.getAttribute?.('data-role'));
  if (selfRole) {
    return selfRole;
  }

  const nestedRoleEl = el.querySelector?.(ZETA_SELECTORS.EXPLICIT_ROLE);
  const nestedRole = parseExplicitRole(nestedRoleEl?.getAttribute?.('data-role'));
  if (nestedRole) {
    return nestedRole;
  }

  // 실제 제타에서는 사용자 메시지에도 아바타(img)와 span.caption1(Guest 등)이 함께 렌더링되므로
  // .bg-bubble-user를 최우선으로 판별한다.
  const hasExplicitUserBubble = matchesOrContains(el, '.bg-bubble-user');
  if (hasExplicitUserBubble) {
    return 'user';
  }

  const hasCharacterBubble = matchesOrContains(el, ZETA_SELECTORS.CHARACTER_BUBBLE);
  // 실제 제타 내레이터 박스는 .bg-gray-main 안에 .text-gray-200 및 장식용 .pointer-events-none.self-end를 포함하므로
  // 일반 .self-end 사용자 신호보다 먼저 내레이터를 판별한다.
  const hasNarratorBubble = matchesOrContains(el, ZETA_SELECTORS.NARRATOR_BUBBLE);
  if (hasNarratorBubble && !hasCharacterBubble) {
    return 'narrator';
  }

  const hasCharacterAvatar = matchesOrContains(el, ZETA_SELECTORS.CHARACTER_AVATAR);
  const hasSpeakerLabel = matchesOrContains(el, ZETA_SELECTORS.SPEAKER_NAME);

  const hasUserStrongSignal = matchesOrContains(
    el,
    '.self-end:not(.pointer-events-none), .items-end, .justify-end, .bg-primary-400, .bg-primary-500',
  );
  const hasUserSoftSignal = matchesOrContains(el, '.rounded-l-xl') && !hasCharacterBubble;

  if (hasUserStrongSignal && !hasCharacterBubble) {
    return 'user';
  }

  if (hasCharacterBubble || hasCharacterAvatar || hasSpeakerLabel) {
    return 'character';
  }

  if (hasUserSoftSignal) {
    return 'user';
  }

  return 'narrator';
}

function extractMessageId(el: Element, fallbackIndex: number): string {
  const dataKey = el.getAttribute?.('data-key')?.trim();
  if (dataKey) return dataKey;

  const dataMsgId = el.getAttribute?.('data-message-id')?.trim();
  if (dataMsgId) return dataMsgId;

  const zsmMsgId = el.getAttribute?.('data-zsm-message-id')?.trim();
  if (zsmMsgId) return zsmMsgId;

  const innerId = el.querySelector?.(ZETA_SELECTORS.INNER_MESSAGE_ID)?.getAttribute?.('id')?.trim();
  if (innerId) return innerId;

  const selfId = el.getAttribute?.('id')?.trim();
  if (selfId) return selfId;

  return `msg-idx-${fallbackIndex}`;
}

function extractMessageIndex(el: Element, fallbackPosition: number): number {
  const rawSelf = el.getAttribute?.('data-index');
  if (rawSelf !== null && rawSelf !== undefined && rawSelf !== '') {
    const parsed = Number.parseInt(rawSelf, 10);
    if (Number.isFinite(parsed) && parsed >= 0) {
      return parsed;
    }
  }

  const ancestorWithIndex = el.closest?.('[data-index]');
  const rawAncestor = ancestorWithIndex?.getAttribute?.('data-index');
  if (rawAncestor !== null && rawAncestor !== undefined && rawAncestor !== '') {
    const parsed = Number.parseInt(rawAncestor, 10);
    if (Number.isFinite(parsed) && parsed >= 0) {
      return parsed;
    }
  }

  return fallbackPosition;
}

function extractMessageText(el: Element): string {
  const primaryBlocks = el.querySelectorAll?.(ZETA_SELECTORS.MESSAGE_TEXT);
  if (primaryBlocks && primaryBlocks.length > 0) {
    const lines: string[] = [];
    const seen: Element[] = [];
    for (let i = 0; i < primaryBlocks.length; i += 1) {
      const block = primaryBlocks[i];
      if (!block) continue;
      // 중첩된 텍스트 컨테이너가 두 번 합쳐지지 않도록 조상 포함 여부를 확인한다.
      if (seen.some((parent) => parent.contains?.(block))) {
        continue;
      }
      seen.push(block);
      const blockText = extractElementText(block, false);
      if (blockText) {
        lines.push(blockText);
      }
    }
    const joined = normalizeMultilineText(lines.join('\n'));
    if (joined) {
      return joined;
    }
  }

  return extractElementText(el, true);
}

function extractVariantLabel(el: Element): string | undefined {
  const explicit = el.querySelector?.(ZETA_SELECTORS.VARIANT_INDICATOR);
  if (explicit) {
    const attrVal = explicit.getAttribute?.('data-variant')?.trim();
    if (attrVal) {
      const match = VARIANT_LABEL_PATTERN.exec(attrVal);
      return match ? `${match[1]}/${match[2]}` : attrVal;
    }
    const textVal = explicit.textContent?.trim();
    if (textVal) {
      const match = VARIANT_LABEL_PATTERN.exec(textVal);
      return match ? `${match[1]}/${match[2]}` : textVal;
    }
  }

  const candidates = el.querySelectorAll?.('span, div, button');
  if (!candidates) {
    return undefined;
  }

  for (let i = 0; i < candidates.length; i += 1) {
    const node = candidates[i];
    if (!node) continue;
    // 본문 텍스트 안의 분수 표현("1/2")을 재생성 배지로 오인하지 않도록 본문 영역은 건너뛴다.
    if (node.closest?.(ZETA_SELECTORS.MESSAGE_TEXT)) {
      continue;
    }
    if (node.children && node.children.length > 0) {
      continue;
    }
    const raw = node.textContent?.trim();
    if (!raw) continue;
    const match = VARIANT_LABEL_PATTERN.exec(raw);
    if (match && match[1] && match[2]) {
      return `${match[1]}/${match[2]}`;
    }
  }

  return undefined;
}

function extractSpeakerName(el: Element, role: MessageRole): string | undefined {
  const speakerEl = el.querySelector?.(ZETA_SELECTORS.SPEAKER_NAME);
  const label = speakerEl?.textContent?.trim();
  if (label) {
    return label;
  }

  if (role === 'character') {
    const avatar = el.querySelector?.(ZETA_SELECTORS.CHARACTER_AVATAR);
    const alt = avatar?.getAttribute?.('alt')?.trim();
    if (alt && !/^(profile|avatar|image|프로필|아바타)$/i.test(alt)) {
      return alt;
    }
  }

  return undefined;
}

function hasElementStreamingUi(el: Element, activeSlide: Element | null, doc: Document): boolean {
  if (el.getAttribute?.('data-streaming') === 'true') {
    return true;
  }
  // 이전 변형에 남은 신호만 제외하고 슬라이드 밖 공통 로더는 계속 관찰한다.
  const isRelevant = (node: Element) => {
    if (!activeSlide) return true;
    const slide = node.closest(ZETA_SELECTORS.SWIPER_SLIDE);
    return !slide || slide === activeSlide;
  };
  for (const signal of el.querySelectorAll(ZETA_SELECTORS.STREAMING_ATTR)) {
    if (isRelevant(signal)) return true;
  }
  for (const loader of el.querySelectorAll(ZETA_SELECTORS.STREAMING_LOADER)) {
    if (isRelevant(loader) && isElementVisible(loader, doc)) return true;
  }
  return false;
}

function looksLikeChatMessageElement(el: Element): boolean {
  const dataKey = el.getAttribute?.('data-key') ?? '';
  if (
    dataKey.startsWith('message-') ||
    dataKey.startsWith('local-reply-') ||
    el.hasAttribute?.('data-message-id') ||
    el.hasAttribute?.('data-zsm-message')
  ) {
    return true;
  }

  // 일반 [data-index][data-key] 요소는 날짜 구분선·안내 배너 등을 제외하고 실제 메시지 구조를 가진 항목만 인정한다.
  return (
    matchesOrContains(el, ZETA_SELECTORS.MESSAGE_TEXT) ||
    matchesOrContains(el, ZETA_SELECTORS.EXPLICIT_ROLE) ||
    matchesOrContains(el, ZETA_SELECTORS.USER_BUBBLE) ||
    matchesOrContains(el, ZETA_SELECTORS.CHARACTER_BUBBLE) ||
    matchesOrContains(el, ZETA_SELECTORS.NARRATOR_BUBBLE)
  );
}

function extractVisibleMessages(doc: Document): ExtractedDomMessage[] {
  const rawNodes = doc.querySelectorAll?.(ZETA_SELECTORS.MESSAGE_ITEMS);
  if (!rawNodes || rawNodes.length === 0) {
    return [];
  }

  const matchedElements: Element[] = [];
  for (let i = 0; i < rawNodes.length; i += 1) {
    const el = rawNodes[i];
    if (!el) continue;
    if (el.getAttribute?.('data-key') === 'intro-carousel') {
      continue;
    }
    if (!looksLikeChatMessageElement(el)) {
      continue;
    }
    if (matchedElements.some((parent) => parent.contains?.(el))) {
      continue;
    }
    matchedElements.push(el);
  }

  const results: ExtractedDomMessage[] = [];
  for (let i = 0; i < matchedElements.length; i += 1) {
    const el = matchedElements[i]!;
    // 제타의 마지막 캐릭터 답변은 재생성 변형을 위해 .swiper-wrapper 안에 여러 .swiper-slide를 렌더링한다.
    // 비활성 슬라이드 본문이 섞이지 않도록 .swiper-slide-active가 있으면 해당 슬라이드만 스코프로 사용한다.
    const activeSlide = el.querySelector?.(ZETA_SELECTORS.ACTIVE_SWIPER_SLIDE);
    const scopeEl = activeSlide ?? el;

    const index = extractMessageIndex(el, i);
    const id = extractMessageId(el, index);
    const role = detectMessageRole(scopeEl);
    const text = extractMessageText(scopeEl);
    const speakerName = extractSpeakerName(scopeEl, role);
    const avatarUrl =
      role === 'character'
        ? readImageSrc(scopeEl.querySelector?.(ZETA_SELECTORS.CHARACTER_AVATAR))
        : undefined;
    const variantLabel = extractVariantLabel(scopeEl) ?? extractVariantLabel(el);
    const hasElementStreamingSignal = hasElementStreamingUi(el, activeSlide, doc);

    results.push({
      id,
      index,
      role,
      speakerName,
      avatarUrl,
      text,
      variantLabel,
      hasElementStreamingSignal,
    });
  }

  return results;
}

function findScrollContainer(doc: Document): Element | null {
  const explicit = doc.querySelector?.(ZETA_SELECTORS.SCROLL_CONTAINER);
  if (explicit) {
    return explicit;
  }

  const firstMsg = doc.querySelector?.(ZETA_SELECTORS.MESSAGE_ITEMS);
  let cursor: Element | null | undefined = firstMsg?.parentElement;
  const view = doc.defaultView;

  while (cursor && cursor !== doc.body && cursor !== doc.documentElement) {
    const style = view?.getComputedStyle?.(cursor);
    const overflowY = style?.overflowY ?? '';
    if (
      overflowY === 'auto' ||
      overflowY === 'scroll' ||
      cursor.scrollHeight > cursor.clientHeight + 4
    ) {
      return cursor;
    }
    cursor = cursor.parentElement;
  }

  return doc.scrollingElement ?? doc.documentElement ?? doc.body ?? null;
}

function hasPositiveHeight(el: Element, doc: Document): boolean {
  const rect = el.getBoundingClientRect?.();
  if (rect && Number.isFinite(rect.height)) {
    return rect.height > 0;
  }

  const view = doc.defaultView;
  const style = view?.getComputedStyle?.(el);
  if (style?.height) {
    const parsed = Number.parseFloat(style.height);
    if (Number.isFinite(parsed)) {
      return parsed > 0;
    }
  }

  const styleAttr = el.getAttribute?.('style') ?? '';
  const heightMatch = /(?:^|;)\s*height\s*:\s*(\d+(?:\.\d+)?)px/i.exec(styleAttr);
  if (heightMatch?.[1]) {
    return Number.parseFloat(heightMatch[1]) > 0;
  }

  return false;
}

function hasNonZeroVerticalPadding(el: Element | null | undefined, doc: Document): boolean {
  if (!el) return false;

  const view = doc.defaultView;
  const style = view?.getComputedStyle?.(el);
  if (style) {
    const top = Number.parseFloat(style.paddingTop ?? '0');
    const bottom = Number.parseFloat(style.paddingBottom ?? '0');
    if ((Number.isFinite(top) && top > 0) || (Number.isFinite(bottom) && bottom > 0)) {
      return true;
    }
  }

  const styleAttr = el.getAttribute?.('style') ?? '';
  return /padding-(?:top|bottom)\s*:\s*(?:[1-9]\d*(?:\.\d+)?|0\.\d*[1-9]\d*)px/i.test(styleAttr);
}

function hasNonZeroBottomPadding(el: Element | null | undefined, doc: Document): boolean {
  if (!el) return false;

  const view = doc.defaultView;
  const style = view?.getComputedStyle?.(el);
  if (style) {
    const bottom = Number.parseFloat(style.paddingBottom ?? '0');
    if (Number.isFinite(bottom) && bottom > 0) {
      return true;
    }
  }

  const styleAttr = el.getAttribute?.('style') ?? '';
  return /padding-bottom\s*:\s*(?:[1-9]\d*(?:\.\d+)?|0\.\d*[1-9]\d*)px/i.test(styleAttr);
}

function hasBottomVirtualPadding(doc: Document): boolean {
  const virtuosoLists = doc.querySelectorAll?.(ZETA_SELECTORS.VIRTUAL_ITEM_LIST);
  if (virtuosoLists) {
    for (let i = 0; i < virtuosoLists.length; i += 1) {
      if (hasNonZeroBottomPadding(virtuosoLists[i], doc)) {
        return true;
      }
    }
  }

  const firstMsg = doc.querySelector?.(ZETA_SELECTORS.MESSAGE_ITEMS);
  if (hasNonZeroBottomPadding(firstMsg?.parentElement, doc)) {
    return true;
  }

  return false;
}

/**
 * 실제 가상 스크롤 언마운트가 발생 중인지 동적으로 판별한다.
 * 정적 Virtuoso 컨테이너 존재만으로 true를 반환하면 최상단/전체 삭제를 오프스크린으로 오판하므로
 * 실제 높이(>0) 스페이서, scrollTop > 0, 비영(non-zero) 패딩, 또는 상단 인덱스 오프셋만 인정한다.
 */
function detectVirtualSpacer(
  doc: Document,
  visible: readonly ExtractedDomMessage[],
  scrollContainer: Element | null,
): boolean {
  const explicitSpacers = doc.querySelectorAll?.(ZETA_SELECTORS.VIRTUAL_SPACER);
  if (explicitSpacers) {
    for (let i = 0; i < explicitSpacers.length; i += 1) {
      const spacer = explicitSpacers[i];
      if (spacer && hasPositiveHeight(spacer, doc)) {
        return true;
      }
    }
  }

  const scrollTop = scrollContainer?.scrollTop ?? 0;
  if (scrollTop > 0) {
    return true;
  }

  const virtuosoLists = doc.querySelectorAll?.(ZETA_SELECTORS.VIRTUAL_ITEM_LIST);
  if (virtuosoLists) {
    for (let i = 0; i < virtuosoLists.length; i += 1) {
      if (hasNonZeroVerticalPadding(virtuosoLists[i], doc)) {
        return true;
      }
    }
  }

  const firstMsg = doc.querySelector?.(ZETA_SELECTORS.MESSAGE_ITEMS);
  if (hasNonZeroVerticalPadding(firstMsg?.parentElement, doc)) {
    return true;
  }

  // 스크롤 컨테이너의 scrollTop이 0으로 확인된 경우엔 상단 언마운트가 아니므로
  // 스크롤 높이 정보를 알 수 없을 때에만 visible[0].index > 0을 가상 스크롤 보조 신호로 사용한다.
  const hasKnownZeroScrollTop =
    scrollContainer !== null &&
    Number.isFinite(scrollContainer.scrollHeight) &&
    scrollContainer.scrollHeight > 0 &&
    scrollTop === 0;
  if (!hasKnownZeroScrollTop && visible.length > 0 && visible[0]!.index > 0) {
    return true;
  }

  return false;
}

function hasGlobalStopButton(doc: Document): boolean {
  const candidates = doc.querySelectorAll?.(ZETA_SELECTORS.STOP_BUTTON);
  if (!candidates) return false;
  for (let i = 0; i < candidates.length; i += 1) {
    if (isElementVisible(candidates[i], doc)) {
      return true;
    }
  }
  return false;
}

function hasDisabledSendButton(doc: Document): boolean {
  const btn = doc.querySelector?.(ZETA_SELECTORS.DISABLED_SEND_BUTTON);
  return Boolean(btn && isElementVisible(btn, doc));
}

function cloneSnapshot(snapshot: ChatObservationSnapshot): ChatObservationSnapshot {
  return {
    ...snapshot,
    messages: snapshot.messages.map((msg) => ({ ...msg })),
    ...(snapshot.deletedMessageIds ? { deletedMessageIds: [...snapshot.deletedMessageIds] } : {}),
  };
}

/**
 * 제타 채팅 DOM을 MutationObserver와 스트리밍 안정화 타이머(quiescence)로 관찰해
 * 정규화된 ChatObservationSnapshot을 방출하는 어댑터 인스턴스를 생성한다.
 */
export function createZetaDomObserver(options: ZetaDomObserverOptions): ZetaDomObserver {
  const targetDoc = options.doc ?? (typeof document !== 'undefined' ? document : undefined);
  const quiescenceMs = options.quiescenceMs ?? DOM_TIMING.STREAM_QUIESCENCE_MS;
  const debounceMs = Math.min(
    DOM_TIMING.OBSERVER_DEBOUNCE_MS,
    Math.max(10, Math.floor(quiescenceMs / 3)),
  );

  let started = false;
  let hasScannedOnce = false;
  let currentRoomId: string | undefined = targetDoc?.location?.href
    ? (parseZetaRoomId(targetDoc.location.href) ?? undefined)
    : undefined;

  let timeline: ObservedMessage[] = [];
  let activeStream: ActiveStreamState | null = null;
  let lastCharacterName: string | undefined;
  let lastCharacterAvatarUrl: string | undefined;
  let lastCharacterProfile: string | undefined;
  let lastEmittedStreaming = false;
  let lastScrollTop: number | null = null;
  let lastScrollHeight: number | null = null;
  let scrollMovedFlag = false;

  let mutationObserver: MutationObserver | null = null;
  let debounceTimer: ReturnType<typeof setTimeout> | null = null;
  let quiescenceTimer: ReturnType<typeof setTimeout> | null = null;

  let latestSnapshot: ChatObservationSnapshot = {
    roomId: currentRoomId,
    source: options.source,
    messages: [],
    isStreaming: false,
    mutationKind: 'none',
    observedAt: Date.now(),
  };

  const clearDebounceTimer = () => {
    if (debounceTimer !== null) {
      globalThis.clearTimeout(debounceTimer);
      debounceTimer = null;
    }
  };

  const clearQuiescenceTimer = () => {
    if (quiescenceTimer !== null) {
      globalThis.clearTimeout(quiescenceTimer);
      quiescenceTimer = null;
    }
  };

  const scheduleQuiescenceCheck = (delayMs: number) => {
    clearQuiescenceTimer();
    if (!started) return;
    quiescenceTimer = globalThis.setTimeout(() => {
      quiescenceTimer = null;
      if (!started) return;
      scan();
    }, Math.max(10, delayMs));
  };

  const scheduleDebouncedScan = () => {
    if (!started) return;
    clearDebounceTimer();
    debounceTimer = globalThis.setTimeout(() => {
      debounceTimer = null;
      if (!started) return;
      scan();
    }, debounceMs);
  };

  const handleScroll = () => {
    scrollMovedFlag = true;
    scheduleDebouncedScan();
  };

  const scan = () => {
    if (!targetDoc) {
      return;
    }

    const now = Date.now();
    const extracted = extractVisibleMessages(targetDoc);

    // 스크롤 상태와 가상 스크롤 스페이서 감지
    const scrollContainer = findScrollContainer(targetDoc);
    let isNearBottom = true;
    let isAtBottomEdge = false;
    let scrollMoved = scrollMovedFlag;
    scrollMovedFlag = false;
    let currentTop = 0;
    let scrollHeightShrank = false;

    if (scrollContainer && scrollContainer.scrollHeight > 0) {
      currentTop = scrollContainer.scrollTop ?? 0;
      const currentScrollHeight = scrollContainer.scrollHeight;
      if (
        lastScrollHeight !== null &&
        currentScrollHeight < lastScrollHeight - SCROLL_MOVE_EPSILON_PX
      ) {
        scrollHeightShrank = true;
      }
      if (lastScrollTop !== null && Math.abs(currentTop - lastScrollTop) > SCROLL_MOVE_EPSILON_PX) {
        scrollMoved = true;
      }
      lastScrollTop = currentTop;
      lastScrollHeight = currentScrollHeight;

      const distanceToBottom =
        currentScrollHeight - (currentTop + scrollContainer.clientHeight);
      isNearBottom = distanceToBottom <= NEAR_BOTTOM_THRESHOLD_PX;
      isAtBottomEdge = distanceToBottom <= 16;
    }

    const hasVirtualSpacer = detectVirtualSpacer(targetDoc, extracted, scrollContainer);
    const hasBottomVirtualSpacer = hasBottomVirtualPadding(targetDoc);

    // 전체 메시지 삭제 또는 하단 메시지 삭제로 scrollHeight가 줄어들며 브라우저가 scrollTop을
    // 자동 감소시킨 경우(바닥 근처이고 하단 가상 패딩 없음)는 사용자 스크롤이 아니다.
    if (
      (extracted.length === 0 && currentTop === 0 && !hasVirtualSpacer) ||
      (scrollHeightShrank && isNearBottom && !hasBottomVirtualSpacer)
    ) {
      scrollMoved = false;
    }

    // 스트리밍 신호 + quiescence 윈도우 판별
    const stopButtonVisible = hasGlobalStopButton(targetDoc);
    const sendButtonDisabled = hasDisabledSendButton(targetDoc);
    const prevById = new Map<string, ObservedMessage>();
    for (const msg of timeline) {
      prevById.set(msg.id, msg);
    }

    let latestChar: ExtractedDomMessage | null = null;
    for (let i = extracted.length - 1; i >= 0; i -= 1) {
      if (extracted[i]?.role === 'character') {
        latestChar = extracted[i]!;
        break;
      }
    }

    let streamingMessageId: string | null = null;
    if (latestChar) {
      const latestHash = hashText(latestChar.text);
      const prevLatest = prevById.get(latestChar.id);
      const textChangedFromPrev = Boolean(prevLatest && prevLatest.contentHash !== latestHash);
      const rolePromotedToCharacter = Boolean(prevLatest && prevLatest.role !== 'character');
      const domStreamingSignal =
        latestChar.hasElementStreamingSignal ||
        stopButtonVisible ||
        (sendButtonDisabled && (textChangedFromPrev || !prevLatest || rolePromotedToCharacter));

      if (domStreamingSignal) {
        activeStream = {
          messageId: latestChar.id,
          lastTextHash: latestHash,
          lastActivityAt: now,
        };
        streamingMessageId = latestChar.id;
        scheduleQuiescenceCheck(quiescenceMs);
      } else if (activeStream && activeStream.messageId === latestChar.id) {
        if (latestHash !== activeStream.lastTextHash) {
          // 스트리밍 UI가 사라졌더라도 본문이 계속 변하면 안정화 타이머를 연장한다.
          activeStream.lastTextHash = latestHash;
          activeStream.lastActivityAt = now;
          streamingMessageId = latestChar.id;
          scheduleQuiescenceCheck(quiescenceMs);
        } else {
          const elapsed = now - activeStream.lastActivityAt;
          if (sendButtonDisabled && elapsed < MAX_DISABLED_SEND_HOLD_MS) {
            // 실제 제타에서는 생성 중 청크 사이에 1초 이상 공백이 생겨도 전송 버튼이 계속 disabled 상태이므로
            // 버튼이 다시 활성화될 때까지(최대 15초 상한) 조기 확정을 보류한다.
            streamingMessageId = latestChar.id;
            scheduleQuiescenceCheck(Math.min(quiescenceMs, MAX_DISABLED_SEND_HOLD_MS - elapsed));
          } else if (elapsed < quiescenceMs) {
            streamingMessageId = latestChar.id;
            scheduleQuiescenceCheck(quiescenceMs - elapsed);
          } else {
            // 스트리밍 UI 종료 + quiescenceMs 동안 텍스트 무변화 -> 확정 전환.
            activeStream = null;
            clearQuiescenceTimer();
          }
        }
      } else {
        activeStream = null;
        clearQuiescenceTimer();
      }
    } else if (stopButtonVisible) {
      // 캐릭터 말풍선이 아직 렌더링되기 전에도 중단 버튼이 보이면 스트리밍 중으로 유지한다.
      scheduleQuiescenceCheck(quiescenceMs);
    } else {
      activeStream = null;
      clearQuiescenceTimer();
    }

    const visibleInputs: DomMessageInput[] = [];
    for (const item of extracted) {
      const isItemStreaming =
        item.id === streamingMessageId || item.hasElementStreamingSignal;
      if (!item.text && !isItemStreaming) {
        continue;
      }
      visibleInputs.push({
        id: item.id,
        index: item.index,
        role: item.role,
        speakerName: item.speakerName,
        avatarUrl: item.avatarUrl,
        text: item.text,
        isStreaming: isItemStreaming,
        variantLabel: item.variantLabel,
      });
    }

    const reconciled = reconcileTimeline({
      previous: timeline,
      visible: visibleInputs,
      isNearBottom,
      scrollMoved,
      hasVirtualSpacer,
      hasBottomVirtualSpacer,
      atBottomWithoutVirtualTail: isAtBottomEdge && !hasBottomVirtualSpacer,
      now,
    });

    // 새 메시지 없이 기존 두 구간이 한 화면에 함께 나타나도 보류 판정을 다시 확인한다.
    const coverageChanged = reconciled.messages.some((msg, i) =>
      msg.observedStart !== timeline[i]?.observedStart);
    timeline = reconciled.messages;

    const snapshotIsStreaming = reconciled.isStreaming || stopButtonVisible;
    const introProfile = extractIntroProfileText(targetDoc);

    let characterName = lastCharacterName;
    let characterAvatarUrl = lastCharacterAvatarUrl;

    if (options.source === 'top-frame') {
      const hostContext = extractHostRoomContext(targetDoc);
      if (hostContext) {
        if (!currentRoomId) {
          currentRoomId = hostContext.roomId;
        }
        characterName = hostContext.characterName;
        characterAvatarUrl = hostContext.characterAvatarUrl ?? characterAvatarUrl;
      }
    }

    for (let i = timeline.length - 1; i >= 0; i -= 1) {
      const msg = timeline[i];
      if (msg && msg.role === 'character') {
        if (!characterName && msg.speakerName) {
          characterName = msg.speakerName;
        }
        if (!characterAvatarUrl && msg.avatarUrl) {
          characterAvatarUrl = msg.avatarUrl;
        }
        if (characterName && characterAvatarUrl) {
          break;
        }
      }
    }

    const characterProfile = introProfile ?? lastCharacterProfile;
    const metadataChanged =
      characterName !== lastCharacterName ||
      characterAvatarUrl !== lastCharacterAvatarUrl ||
      characterProfile !== lastCharacterProfile;
    const streamingStateChanged = snapshotIsStreaming !== lastEmittedStreaming;

    lastCharacterName = characterName;
    lastCharacterAvatarUrl = characterAvatarUrl;
    lastCharacterProfile = characterProfile;
    lastEmittedStreaming = snapshotIsStreaming;

    latestSnapshot = {
      roomId: currentRoomId,
      source: options.source,
      characterName,
      characterAvatarUrl,
      characterProfile,
      messages: timeline,
      isStreaming: snapshotIsStreaming,
      mutationKind: reconciled.mutationKind,
      affectedMessageId: reconciled.affectedMessageId,
      deletedMessageIds: reconciled.deletedIds.length > 0 ? reconciled.deletedIds : undefined,
      observedAt: now,
    };

    const isInitialEmission =
      !hasScannedOnce &&
      (timeline.length > 0 || Boolean(characterName) || Boolean(characterProfile));
    hasScannedOnce = true;

    if (
      isInitialEmission ||
      coverageChanged ||
      reconciled.mutationKind !== 'none' ||
      streamingStateChanged ||
      metadataChanged
    ) {
      options.onSnapshot(cloneSnapshot(latestSnapshot));
    }
  };

  return {
    start() {
      if (started) {
        return;
      }
      started = true;

      scan();

      if (!targetDoc) {
        return;
      }

      const root = targetDoc.body ?? targetDoc.documentElement;
      const ObserverCtor =
        targetDoc.defaultView?.MutationObserver ??
        (typeof MutationObserver !== 'undefined' ? MutationObserver : undefined);

      if (root && ObserverCtor) {
        mutationObserver = new ObserverCtor(() => {
          scheduleDebouncedScan();
        });
        mutationObserver.observe(root, {
          childList: true,
          subtree: true,
          characterData: true,
          attributes: true,
          attributeFilter: [
            'data-streaming',
            'data-key',
            'data-index',
            'data-variant',
            'disabled',
            'class',
            'style',
          ],
        });
      }

      targetDoc.addEventListener?.('scroll', handleScroll, { capture: true, passive: true });
    },

    stop() {
      started = false;
      clearDebounceTimer();
      clearQuiescenceTimer();
      if (mutationObserver) {
        mutationObserver.disconnect();
        mutationObserver = null;
      }
      targetDoc?.removeEventListener?.('scroll', handleScroll, true);
    },

    reset(roomId?: string) {
      clearDebounceTimer();
      clearQuiescenceTimer();
      timeline = [];
      activeStream = null;
      hasScannedOnce = false;
      lastCharacterName = undefined;
      lastCharacterAvatarUrl = undefined;
      lastCharacterProfile = undefined;
      lastEmittedStreaming = false;
      lastScrollTop = null;
      lastScrollHeight = null;
      scrollMovedFlag = false;
      currentRoomId =
        roomId ??
        (targetDoc?.location?.href ? (parseZetaRoomId(targetDoc.location.href) ?? undefined) : undefined);

      latestSnapshot = {
        roomId: currentRoomId,
        source: options.source,
        messages: [],
        isStreaming: false,
        mutationKind: 'none',
        observedAt: Date.now(),
      };

      if (started) {
        scan();
      }
    },

    getSnapshot() {
      return cloneSnapshot(latestSnapshot);
    },
  };
}
