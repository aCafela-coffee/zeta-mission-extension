import { defineContentScript } from 'wxt/utils/define-content-script';
import { createZetaDomObserver } from '../src/dom/zetaAdapter';
import type { ExtensionRequest, ExtensionResponse, TabPushMessage } from '../src/shared/protocol';
import type { ChatObservationSnapshot } from '../src/shared/types';

function isPingpongPullSnapshotMessage(
  value: unknown,
): value is Extract<TabPushMessage, { type: 'PINGPONG_PULL_SNAPSHOT' }> {
  return Boolean(
    value &&
      typeof value === 'object' &&
      'type' in value &&
      (value as { type: unknown }).type === 'PINGPONG_PULL_SNAPSHOT' &&
      'roomId' in value &&
      typeof (value as { roomId: unknown }).roomId === 'string',
  );
}

export default defineContentScript({
  matches: ['https://frame.pingpong.ai/*'],
  allFrames: true,
  runAt: 'document_start',
  main(ctx) {
    // 최상위 창이 아닌 채팅 임베드 iframe 컨텍스트에서만 DOM을 관찰해 background로 중계한다.
    if (window.self === window.top) {
      return;
    }
    // 제타의 사전 예열용 빈 iframe(warm.html)은 실제 채팅방 DOM이 아니므로 관찰·중계에서 제외한다.
    if (/\/warm(?:\.html)?$/i.test(window.location.pathname)) {
      return;
    }

    // 이 문서가 속한 방을 DOM 로딩 전에 확인한다. 다른 방의 pull로는 재지정하지 않는다.
    const ready = chrome.runtime
      .sendMessage({ type: 'FRAME_READY' } satisfies ExtensionRequest)
      .then((response: ExtensionResponse) =>
        response.ok && response.type === 'FRAME_ROOM' ? response.roomId : undefined,
      )
      .catch(() => undefined);

    let retired = false;
    const sendSnapshot = (snapshot: ChatObservationSnapshot) => {
      if (ctx.isInvalid || retired) {
        return;
      }
      const message: ExtensionRequest = {
        type: 'FRAME_OBSERVATION',
        snapshot,
      };
      try {
        const maybePromise = chrome.runtime.sendMessage(message);
        if (maybePromise && typeof maybePromise.catch === 'function') {
          maybePromise.catch(() => {
            // 확장 리로드 등으로 컨텍스트가 무효화된 경우의 오류는 조용히 무시한다.
          });
        }
      } catch {
        // 동기적으로 Extension context invalidated가 발생해도 페이지 동작에 영향을 주지 않는다.
      }
    };

    const observer = createZetaDomObserver({
      source: 'pingpong-frame',
      doc: document,
      onSnapshot: sendSnapshot,
    });

    let boundRoomId: string | null = null;
    let started = false;
    // 이전 방의 요청이 방 전환 이후에야 응답하면 탭 URL만으로는 출처를 알 수 없다.
    // 숨겨진 문서는 읽지 않고 실제 화면에 나타난 시점부터 관찰한다.
    const visibility = new IntersectionObserver((entries) => {
      if (ctx.isInvalid || retired || !boundRoomId || started) return;
      const entry = entries.at(-1);
      if (!entry?.isIntersecting || !entry.intersectionRect.width || !entry.intersectionRect.height) {
        return;
      }
      visibility.disconnect();
      started = true;
      observer.reset(boundRoomId);
      observer.start();
    });
    const observeVisibility = () => {
      if (!ctx.isInvalid && !retired) visibility.observe(document.documentElement);
    };

    const retire = () => {
      retired = true;
      visibility.disconnect();
      chrome.runtime.onMessage.removeListener(handleRuntimeMessage);
      observer.stop();
    };

    const sync = async (requestedRoomId?: string) => {
      const initialRoomId = await ready;
      if (initialRoomId === undefined || ctx.isInvalid || retired) return;

      // 방 진입 전 생성된 문서만 최초의 유효한 pull로 연결할 수 있다.
      const roomId = boundRoomId ?? initialRoomId ?? requestedRoomId;
      if (!roomId) return;
      if (requestedRoomId && requestedRoomId !== roomId) {
        // 다른 방의 DOM이 들어왔을 수 있어 원래 방에 복귀해도 이 문서는 재사용하지 않는다.
        retire();
        return;
      }
      if (!boundRoomId) {
        boundRoomId = roomId;
        if (document.readyState === 'loading') {
          ctx.addEventListener(document, 'DOMContentLoaded', observeVisibility, { once: true });
        } else {
          observeVisibility();
        }
      } else if (requestedRoomId && started) {
        sendSnapshot(observer.getSnapshot());
      }
    };

    const handleRuntimeMessage = (message: unknown) => {
      if (isPingpongPullSnapshotMessage(message)) {
        void sync(message.roomId);
      }
    };
    chrome.runtime.onMessage.addListener(handleRuntimeMessage);
    void sync();

    ctx.onInvalidated(retire);
  },
});
