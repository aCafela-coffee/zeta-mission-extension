import { defineContentScript } from 'wxt/utils/define-content-script';
import { createZetaDomObserver } from '../src/dom/zetaAdapter';
import type { ExtensionRequest, TabPushMessage } from '../src/shared/protocol';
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
  runAt: 'document_idle',
  main(ctx) {
    // 최상위 창이 아닌 채팅 임베드 iframe 컨텍스트에서만 DOM을 관찰해 background로 중계한다.
    if (window.self === window.top) {
      return;
    }
    // 제타의 사전 예열용 빈 iframe(warm.html)은 실제 채팅방 DOM이 아니므로 관찰·중계에서 제외한다.
    if (/\/warm(?:\.html)?$/i.test(window.location.pathname)) {
      return;
    }

    const sendSnapshot = (snapshot: ChatObservationSnapshot) => {
      if (ctx.isInvalid) {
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

    // top-frame 준비 완료 또는 방 전환 시 background가 스냅샷 풀을 요청하면 즉시 최신 상태를 전송한다.
    const handleRuntimeMessage = (message: unknown) => {
      if (ctx.isInvalid || !isPingpongPullSnapshotMessage(message)) {
        return;
      }
      if (message.reset) {
        observer.reset(message.roomId);
      }
      const currentSnapshot = observer.getSnapshot();
      sendSnapshot({
        ...currentSnapshot,
        roomId: message.roomId,
      });
    };

    chrome.runtime.onMessage.addListener(handleRuntimeMessage);
    observer.start();

    ctx.onInvalidated(() => {
      chrome.runtime.onMessage.removeListener(handleRuntimeMessage);
      observer.stop();
    });
  },
});
