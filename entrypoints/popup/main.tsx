import React, { useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import type { ExtensionResponse } from '../../src/shared/protocol';
import type { ExtensionStatusSummary } from '../../src/shared/types';
import './popup.css';

function PopupApp() {
  const [status, setStatus] = useState<ExtensionStatusSummary | null>(null);

  useEffect(() => {
    void chrome.runtime
      .sendMessage({ type: 'GET_STATUS' })
      .then((res: ExtensionResponse) => {
        if (res?.ok && res.type === 'STATUS') {
          setStatus(res.status);
        }
      })
      .catch(() => {
        // 팝업 초기 조회 실패 시 기본 상태 유지
      });
  }, []);

  const handleOpenOptions = () => {
    void chrome.runtime.openOptionsPage();
  };

  const handleOpenZeta = () => {
    void chrome.tabs.create({ url: 'https://zeta-ai.io/ko' });
  };

  return (
    <main className="pop-shell">
      <header className="pop-header">
        <h1 className="pop-title">Zeta Mission</h1>
        <p className="pop-sub">제타 채팅방 대화 방향 힌트 &amp; 미션</p>
      </header>

      <section className="pop-list" aria-label="확장 상태 요약">
        <div className="pop-row">
          <span className="pop-label">세션 API 키</span>
          <span
            className={`pop-pill ${status?.hasApiKey ? 'pop-pill--ok' : 'pop-pill--warn'}`}
          >
            {status?.hasApiKey ? '세션에 저장됨' : '미설정'}
          </span>
        </div>

        <div className="pop-row">
          <span className="pop-label">달성 기록</span>
          <span className="pop-value">{status ? `${status.achievementsCount}건` : '—'}</span>
        </div>

        {status?.debugMode && (
          <div className="pop-row">
            <span className="pop-label">디버그 모드</span>
            <span className="pop-pill pop-pill--ok">켜짐</span>
          </div>
        )}
      </section>

      <div className="pop-actions">
        <button type="button" className="pop-btn pop-btn-primary" onClick={handleOpenOptions}>
          설정 열기
        </button>
        <button type="button" className="pop-btn pop-btn-secondary" onClick={handleOpenZeta}>
          제타 열기
        </button>
      </div>
    </main>
  );
}

const container = document.getElementById('root');
if (container) {
  createRoot(container).render(
    <React.StrictMode>
      <PopupApp />
    </React.StrictMode>,
  );
}
