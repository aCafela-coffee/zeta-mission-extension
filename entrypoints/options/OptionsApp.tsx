import React, { useCallback, useEffect, useMemo, useState } from 'react';
import type { ExtensionRequest, ExtensionResponse, TabPushMessage } from '../../src/shared/protocol';
import type { AchievementRecord, ExtensionStatusSummary } from '../../src/shared/types';

async function sendRuntimeMessage(request: ExtensionRequest): Promise<ExtensionResponse> {
  return chrome.runtime.sendMessage(request);
}

function formatDate(timestamp: number): string {
  try {
    return new Intl.DateTimeFormat('ko-KR', {
      year: 'numeric',
      month: 'long',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    }).format(new Date(timestamp));
  } catch {
    return new Date(timestamp).toLocaleString();
  }
}

function OptionsAvatar({ name, avatarUrl }: { name: string; avatarUrl?: string }) {
  const [failed, setFailed] = useState(false);
  const initial = (name.trim().charAt(0) || '?').toUpperCase();

  if (avatarUrl && !failed) {
    return (
      <img
        className="opt-avatar"
        src={avatarUrl}
        alt={`${name} 프로필`}
        loading="lazy"
        referrerPolicy="no-referrer"
        onError={() => setFailed(true)}
      />
    );
  }

  return (
    <span className="opt-avatar-fallback" aria-hidden="true">
      {initial}
    </span>
  );
}

export function OptionsApp() {
  const [status, setStatus] = useState<ExtensionStatusSummary>({
    consent: { granted: false, updatedAt: 0, version: 1 },
    hasApiKey: false,
    achievementsCount: 0,
    debugMode: false,
  });
  const [achievements, setAchievements] = useState<AchievementRecord[]>([]);
  const [apiKeyInput, setApiKeyInput] = useState('');
  const [showKey, setShowKey] = useState(false);
  const [isBusy, setIsBusy] = useState(false);
  const [feedback, setFeedback] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null);

  const loadAll = useCallback(async () => {
    try {
      const [statusRes, achRes] = await Promise.all([
        sendRuntimeMessage({ type: 'GET_STATUS' }),
        sendRuntimeMessage({ type: 'GET_ACHIEVEMENTS' }),
      ]);
      if (statusRes.ok && statusRes.type === 'STATUS') {
        setStatus(statusRes.status);
      }
      if (achRes.ok && achRes.type === 'ACHIEVEMENTS') {
        setAchievements(achRes.achievements);
      }
    } catch {
      setFeedback({
        kind: 'error',
        text: '확장 상태를 불러오지 못했어요. 페이지를 새로고침해 주세요.',
      });
    }
  }, []);

  useEffect(() => {
    void loadAll();

    const messageListener = (message: TabPushMessage) => {
      if (message?.type === 'STATUS_CHANGED') {
        setStatus(message.status);
      }
    };
    const storageListener: Parameters<typeof chrome.storage.onChanged.addListener>[0] = (
      _changes,
      areaName,
    ) => {
      if (areaName === 'local' || areaName === 'session') {
        void loadAll();
      }
    };

    chrome.runtime.onMessage.addListener(messageListener);
    chrome.storage?.onChanged?.addListener(storageListener);
    return () => {
      chrome.runtime.onMessage.removeListener(messageListener);
      chrome.storage?.onChanged?.removeListener(storageListener);
    };
  }, [loadAll]);

  const sortedAchievements = useMemo(
    () => [...achievements].sort((a, b) => b.achievedAt - a.achievedAt),
    [achievements],
  );

  const handleSaveKey = async (event: React.FormEvent) => {
    event.preventDefault();
    const trimmed = apiKeyInput.trim();
    if (!trimmed) {
      setFeedback({ kind: 'error', text: 'Gemini API 키를 입력해 주세요.' });
      return;
    }

    setIsBusy(true);
    setFeedback(null);
    try {
      const res = await sendRuntimeMessage({ type: 'SET_API_KEY', apiKey: trimmed });
      if (res.ok && res.type === 'API_KEY_UPDATED') {
        // 입력 필드를 즉시 비워 화면이나 메모리 잔류를 최소화한다.
        setApiKeyInput('');
        setShowKey(false);
        setStatus((prev) => ({ ...prev, hasApiKey: res.hasApiKey }));
        setFeedback({
          kind: 'ok',
          text: 'API 키가 현재 브라우저 세션에 저장되었어요.',
        });
      } else if (!res.ok) {
        setFeedback({ kind: 'error', text: res.error.message });
      }
    } catch {
      setFeedback({ kind: 'error', text: 'API 키 저장 중 오류가 발생했어요.' });
    } finally {
      setIsBusy(false);
    }
  };

  const handleClearKey = async () => {
    setIsBusy(true);
    setFeedback(null);
    try {
      const res = await sendRuntimeMessage({ type: 'CLEAR_API_KEY' });
      if (res.ok && res.type === 'API_KEY_UPDATED') {
        setApiKeyInput('');
        setStatus((prev) => ({ ...prev, hasApiKey: false }));
        setFeedback({ kind: 'ok', text: '세션에 저장된 API 키를 지웠어요.' });
      } else if (!res.ok) {
        setFeedback({ kind: 'error', text: res.error.message });
      }
    } catch {
      setFeedback({ kind: 'error', text: 'API 키를 지우는 중 오류가 발생했어요.' });
    } finally {
      setIsBusy(false);
    }
  };

  const handleToggleDebugMode = async () => {
    const nextEnabled = !status.debugMode;
    setIsBusy(true);
    setFeedback(null);
    try {
      const res = await sendRuntimeMessage({ type: 'SET_DEBUG_MODE', enabled: nextEnabled });
      if (res.ok && res.type === 'DEBUG_MODE_UPDATED') {
        setStatus((prev) => ({ ...prev, debugMode: res.debugMode }));
      }
    } catch {
      setFeedback({ kind: 'error', text: '디버그 모드 설정을 변경하지 못했어요.' });
    } finally {
      setIsBusy(false);
    }
  };

  const handleDeleteAchievement = async (achievementId: string) => {
    try {
      const res = await sendRuntimeMessage({ type: 'DELETE_ACHIEVEMENT', achievementId });
      if (res.ok && res.type === 'ACHIEVEMENT_DELETED') {
        setAchievements(res.achievements);
        setStatus((prev) => ({ ...prev, achievementsCount: res.achievements.length }));
      }
    } catch {
      setFeedback({ kind: 'error', text: '달성 기록을 삭제하지 못했어요.' });
    }
  };

  return (
    <main className="opt-shell">
      <header className="opt-header">
        <span className="opt-brand-pill">Zeta Mission</span>
        <h1 className="opt-title">설정</h1>
        <p className="opt-subtitle">Gemini API 키와 디버그 모드, 달성 기록을 관리합니다.</p>
      </header>

      {/* 섹션 1: Gemini API 키 (세션 전용) */}
      <section className="opt-card" aria-labelledby="opt-key-heading">
        <div className="opt-card-head">
          <h2 id="opt-key-heading" className="opt-card-title">
            Gemini API 키
          </h2>
          <span
            className={`opt-badge ${status.hasApiKey ? 'opt-badge--ok' : 'opt-badge--warn'}`}
            data-testid="options-key-status"
          >
            {status.hasApiKey ? '세션에 저장됨' : '미설정'}
          </span>
        </div>

        <p className="opt-card-desc">
          API 키는 현재 브라우저 세션에만 임시 보관되며, Chrome을 완전히 종료하고 다시 시작하면
          자동으로 비워집니다.
        </p>

        <form className="opt-key-form" onSubmit={handleSaveKey} autoComplete="off">
          <div className="opt-input-group">
            <input
              type={showKey ? 'text' : 'password'}
              className="opt-input"
              data-testid="options-api-key-input"
              aria-label="Gemini API 키"
              placeholder={
                status.hasApiKey
                  ? '새 키를 입력해 덮어쓸 수 있어요'
                  : 'Google AI Studio에서 발급한 Gemini API 키를 입력하세요'
              }
              value={apiKeyInput}
              onChange={(event) => setApiKeyInput(event.target.value)}
              spellCheck={false}
              autoCapitalize="off"
              autoCorrect="off"
            />
            <button
              type="button"
              className="opt-btn opt-btn-secondary"
              onClick={() => setShowKey((prev) => !prev)}
            >
              {showKey ? '숨기기' : '표시'}
            </button>
          </div>

          <div className="opt-actions">
            <button
              type="submit"
              className="opt-btn opt-btn-primary"
              data-testid="options-save-key-btn"
              disabled={isBusy || apiKeyInput.trim().length === 0}
            >
              저장
            </button>
            <button
              type="button"
              className="opt-btn opt-btn-danger"
              data-testid="options-clear-key-btn"
              disabled={isBusy || !status.hasApiKey}
              onClick={handleClearKey}
            >
              키 지우기
            </button>
          </div>
        </form>

        {feedback && (
          <p
            className={`opt-feedback ${
              feedback.kind === 'ok' ? 'opt-feedback--ok' : 'opt-feedback--error'
            }`}
            role="status"
          >
            {feedback.text}
          </p>
        )}
      </section>

      {/* 섹션 2: 디버그 모드 */}
      <section className="opt-card opt-card--row" aria-labelledby="opt-debug-heading">
        <div className="opt-card-copy">
          <h2 id="opt-debug-heading" className="opt-card-title">
            디버그 모드
          </h2>
          <p className="opt-card-desc">
            미션 팝오버에 디버그 탭을 표시해 관찰된 메시지·발화자·경계, 판정 조건별 점수, 스킵
            로그와 수동 재판정 버튼을 확인할 수 있어요.
          </p>
        </div>

        <button
          type="button"
          role="switch"
          aria-checked={status.debugMode}
          aria-labelledby="opt-debug-heading"
          className="opt-switch"
          data-testid="options-debug-toggle"
          disabled={isBusy}
          onClick={handleToggleDebugMode}
        >
          <span className="opt-switch-thumb" />
        </button>
      </section>

      {/* 섹션 3: 달성 기록 관리 */}
      <section className="opt-card" aria-labelledby="opt-history-heading">
        <div className="opt-card-head">
          <h2 id="opt-history-heading" className="opt-card-title">
            달성 기록 ({sortedAchievements.length}건)
          </h2>
        </div>

        {sortedAchievements.length === 0 ? (
          <p className="opt-empty">아직 저장된 미션 달성 기록이 없어요.</p>
        ) : (
          <div className="opt-history-list">
            {sortedAchievements.map((record) => (
              <article key={record.id} className="opt-history-item">
                <div className="opt-history-top">
                  <div className="opt-char-row">
                    <OptionsAvatar
                      name={record.characterName}
                      avatarUrl={record.characterAvatarUrl}
                    />
                    <div className="opt-history-meta">
                      <span className="opt-history-char">{record.characterName}</span>
                      <span className="opt-history-date">
                        {formatDate(record.achievedAt)} · {Math.max(1, record.turnsTaken)}턴 소요
                      </span>
                    </div>
                  </div>
                  <button
                    type="button"
                    className="opt-btn opt-btn-secondary opt-btn-sm"
                    aria-label={`${record.missionDescription} 기록 삭제`}
                    onClick={() => handleDeleteAchievement(record.id)}
                  >
                    삭제
                  </button>
                </div>

                <p className="opt-history-desc">{record.missionDescription}</p>
                <blockquote className="opt-quote">{record.achievedReply}</blockquote>
              </article>
            ))}
          </div>
        )}
      </section>
    </main>
  );
}
