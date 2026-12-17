import { useEffect, useRef, type RefObject } from 'react';

const FOCUSABLE_SELECTOR = [
  'button:not([disabled])',
  '[href]',
  'input:not([disabled]):not([type="hidden"])',
  'select:not([disabled])',
  'textarea:not([disabled])',
  '[tabindex]:not([tabindex="-1"])',
].join(', ');

function getDeepActiveElement(shadowRoot: ShadowRoot | null): HTMLElement | null {
  if (shadowRoot?.activeElement instanceof HTMLElement) {
    return shadowRoot.activeElement;
  }
  if (document.activeElement instanceof HTMLElement) {
    return document.activeElement;
  }
  return null;
}

function getFocusableElements(container: HTMLElement): HTMLElement[] {
  return Array.from(container.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)).filter(
    (el) => !el.hasAttribute('disabled') && el.getAttribute('aria-hidden') !== 'true' && el.offsetParent !== null,
  );
}

/**
 * Shadow DOM 내부 모달을 위한 키보드 포커스 트랩 훅.
 * - 열릴 때 이전 포커스를 저장하고 모달 첫 번째 포커스 가능 요소로 이동한다.
 * - Tab / Shift+Tab 순환과 Escape 닫기(호스트 페이지 단축키 전파 차단)를 처리한다.
 * - 닫힐 때 기존 트리거 또는 대체 진입 버튼으로 포커스를 복귀시킨다.
 */
export function useFocusTrap(
  isOpen: boolean,
  containerRef: RefObject<HTMLElement | null>,
  shadowRoot: ShadowRoot | null,
  onClose?: () => void,
  fallbackSelector = '[data-testid="zsm-entry-btn"], [data-testid="zsm-toggle-collapse"]',
): void {
  const previousFocusRef = useRef<HTMLElement | null>(null);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  useEffect(() => {
    if (!isOpen) return;

    previousFocusRef.current = getDeepActiveElement(shadowRoot);

    const frameId = requestAnimationFrame(() => {
      const container = containerRef.current;
      if (!container) return;
      const focusables = getFocusableElements(container);
      const target = focusables[0] ?? container;
      target.focus({ preventScroll: true });
    });

    const handleKeyDown = (event: KeyboardEvent) => {
      const container = containerRef.current;
      if (!container) return;

      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        onCloseRef.current?.();
        return;
      }

      if (event.key !== 'Tab') return;

      const focusables = getFocusableElements(container);
      if (focusables.length === 0) {
        event.preventDefault();
        container.focus({ preventScroll: true });
        return;
      }

      const first = focusables[0]!;
      const last = focusables[focusables.length - 1]!;
      const current = getDeepActiveElement(shadowRoot);

      if (event.shiftKey) {
        if (!current || !container.contains(current) || current === first) {
          event.preventDefault();
          last.focus({ preventScroll: true });
        }
      } else {
        if (!current || !container.contains(current) || current === last) {
          event.preventDefault();
          first.focus({ preventScroll: true });
        }
      }
    };

    // 모달 내부 단계 전환으로 포커스된 버튼이 언마운트되더라도 window 캡처 단계에서 Tab/Escape를 안전하게 유지한다.
    window.addEventListener('keydown', handleKeyDown, true);

    return () => {
      cancelAnimationFrame(frameId);
      window.removeEventListener('keydown', handleKeyDown, true);

      const previous = previousFocusRef.current;
      requestAnimationFrame(() => {
        if (previous && previous.isConnected) {
          previous.focus({ preventScroll: true });
          return;
        }
        const fallback = shadowRoot?.querySelector<HTMLElement>(fallbackSelector);
        fallback?.focus({ preventScroll: true });
      });
    };
  }, [isOpen, containerRef, shadowRoot, fallbackSelector]);
}
