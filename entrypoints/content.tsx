import React, { useEffect, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { createShadowRootUi } from 'wxt/utils/content-script-ui/shadow-root';
import { defineContentScript } from 'wxt/utils/define-content-script';
import { DOM_TIMING } from '../src/shared/config';
import { App } from '../src/ui/App';
import '../src/ui/styles/tokens.css';
import '../src/ui/styles/overlay.css';

interface UrlStore {
  get: () => string;
  subscribe: (listener: (nextUrl: string) => void) => () => void;
  notify: (nextUrl: string) => void;
}

function createUrlStore(initialUrl: string): UrlStore {
  let current = initialUrl;
  const listeners = new Set<(nextUrl: string) => void>();

  return {
    get: () => current,
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    notify(nextUrl) {
      if (nextUrl === current) return;
      current = nextUrl;
      for (const listener of listeners) {
        listener(nextUrl);
      }
    },
  };
}

function ContentRoot({ shadowRoot, urlStore }: { shadowRoot: ShadowRoot; urlStore: UrlStore }) {
  const [currentUrl, setCurrentUrl] = useState(() => urlStore.get());

  useEffect(() => {
    setCurrentUrl(urlStore.get());
    return urlStore.subscribe(setCurrentUrl);
  }, [urlStore]);

  return <App shadowRoot={shadowRoot} currentUrl={currentUrl} />;
}

export default defineContentScript({
  matches: ['https://zeta-ai.io/*'],
  cssInjectionMode: 'ui',
  runAt: 'document_idle',
  async main(ctx) {
    // 최상위 프레임에서만 오버레이 UI를 마운트한다.
    if (window.self !== window.top) {
      return;
    }

    const urlStore = createUrlStore(window.location.href);
    const syncUrl = () => {
      urlStore.notify(window.location.href);
    };

    const ui = await createShadowRootUi<Root>(ctx, {
      name: 'zeta-secret-mission-root',
      position: 'overlay',
      anchor: 'body',
      onMount(container, shadow) {
        const root = createRoot(container);
        root.render(<ContentRoot shadowRoot={shadow} urlStore={urlStore} />);
        return root;
      },
      onRemove(root) {
        root?.unmount();
      },
    });

    ui.mount();

    // SPA 라우팅 전환(방 이동, 홈 복귀 등)을 이벤트와 경량 폴링으로 함께 감지한다.
    ctx.addEventListener(window, 'wxt:locationchange', syncUrl);
    ctx.addEventListener(window, 'popstate', syncUrl);
    ctx.addEventListener(window, 'hashchange', syncUrl);
    ctx.setInterval(syncUrl, DOM_TIMING.ROUTE_POLL_INTERVAL_MS);
  },
});
