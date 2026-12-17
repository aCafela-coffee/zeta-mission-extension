import React, { useEffect, useRef } from 'react';
import { useFocusTrap } from '../hooks/useFocusTrap';

interface ConsentModalProps {
  isOpen: boolean;
  consentGranted: boolean;
  hasApiKey: boolean;
  isBusy?: boolean;
  errorMessage?: string | null;
  shadowRoot: ShadowRoot | null;
  onAcceptConsent: () => void;
  onDecline: () => void;
  onOpenSettings: () => void;
  onRecheckKey: () => void;
}

export function ConsentModal({
  isOpen,
  consentGranted,
  hasApiKey,
  isBusy = false,
  errorMessage = null,
  shadowRoot,
  onAcceptConsent,
  onDecline,
  onOpenSettings,
  onRecheckKey,
}: ConsentModalProps) {
  const panelRef = useRef<HTMLDivElement | null>(null);
  // 이미 동의한 상태에서 설정 탭의 STATUS_CHANGED로 hasApiKey가 true로 갱신되더라도
  // 최초 동의 화면으로 되돌아가지 않고 키 확인 단계를 유지한다.
  const isKeyOnlyStep = consentGranted;
  useFocusTrap(isOpen, panelRef, shadowRoot, onDecline);

  // 동의 단계에서 API 키 안내 단계로 전환될 때 새 단계의 첫 포커스 가능 요소로 포커스를 복원한다.
  useEffect(() => {
    if (!isOpen) return;
    const frameId = requestAnimationFrame(() => {
      const panel = panelRef.current;
      if (!panel) return;
      const firstFocusable = panel.querySelector<HTMLElement>(
        'button:not([disabled]), [href], input:not([disabled]), [tabindex]:not([tabindex="-1"])',
      );
      (firstFocusable ?? panel).focus({ preventScroll: true });
    });
    return () => cancelAnimationFrame(frameId);
  }, [isOpen, isKeyOnlyStep]);

  if (!isOpen) return null;

  return (
    <div
      className="zsm-modal-backdrop"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) {
          onDecline();
        }
      }}
    >
      <div
        ref={panelRef}
        className="zsm-modal-panel"
        role="dialog"
        aria-modal="true"
        aria-labelledby="zsm-consent-title"
        tabIndex={-1}
      >
        <div className="zsm-modal-header">
          <div>
            <h2 id="zsm-consent-title" className="zsm-modal-title">
              {isKeyOnlyStep
                ? hasApiKey
                  ? 'Gemini API 키가 준비되었어요'
                  : 'Gemini API 키 설정이 필요해요'
                : '미션 시작 전 안내'}
            </h2>
            <p className="zsm-modal-subtitle">
              {isKeyOnlyStep
                ? hasApiKey
                  ? '세션 API 키가 확인되었습니다. 아래 버튼을 눌러 계속 진행하세요.'
                  : '브라우저가 재시작되었거나 API 키가 설정되지 않았습니다.'
                : '동의와 API 키가 모두 준비되어야 외부 요청을 시작해요. 거절해도 채팅은 그대로 이용할 수 있어요.'}
            </p>
          </div>
          <button
            type="button"
            className="zsm-icon-btn"
            onClick={onDecline}
            aria-label="닫기"
          >
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" aria-hidden="true">
              <path
                d="M6 6L18 18M18 6L6 18"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinecap="round"
              />
            </svg>
          </button>
        </div>

        <div className="zsm-modal-body">
          {isKeyOnlyStep ? (
            <div className="zsm-key-notice">
              <span className="zsm-disclosure-heading">세션 전용 API 키 보관</span>
              <p className="zsm-disclosure-text">
                보안을 위해 Gemini API 키는 브라우저 세션(chrome.storage.session)에만 임시 보관되며,
                브라우저를 다시 시작하면 자동으로 비워집니다. 설정 화면에서 키를 입력한 뒤 아래
                확인 버튼을 눌러 주세요.
              </p>
            </div>
          ) : (
            <ul className="zsm-disclosure-list">
              <li className="zsm-disclosure-item">
                <span className="zsm-disclosure-heading">1. Google Gemini로 전송되는 정보</span>
                <p className="zsm-disclosure-text">
                  캐릭터의 공개 설정(이름·소개)과 미션 생성·판정에 필요한 최근 대화 일부만 전송해요.
                  제타 채팅창에 미션이나 지시를 주입하거나 메시지를 대신 전송하지 않아요.
                </p>
              </li>
              <li className="zsm-disclosure-item">
                <span className="zsm-disclosure-heading">2. 사용 목적</span>
                <p className="zsm-disclosure-text">
                  현재 대화 맥락에 어울리는 미션 3개를 제안하고, 캐릭터의 확정 답변에서 달성
                  순간을 자동 판정하는 데에만 사용해요.
                </p>
              </li>
              <li className="zsm-disclosure-item">
                <span className="zsm-disclosure-heading">3. 저장 범위 및 보안</span>
                <p className="zsm-disclosure-text">
                  API 키는 chrome.storage.session에만 세션 동안 보관하고, 방별 진행 상태와 달성
                  기록만 브라우저 로컬에 저장해요. 전체 대화, 쿠키, 인증 정보는 수집하거나 보관하지
                  않으며 설정에서 언제든 API 키를 지워 전송을 중지할 수 있어요.
                </p>
              </li>
            </ul>
          )}

          {errorMessage && (
            <div className="zsm-error-banner" data-testid="zsm-error-banner" role="alert">
              <p className="zsm-error-text">{errorMessage}</p>
            </div>
          )}
        </div>

        <div className="zsm-modal-footer zsm-modal-footer--end">
          {isKeyOnlyStep ? (
            <>
              <button
                type="button"
                className="zsm-btn zsm-btn-ghost"
                onClick={onDecline}
              >
                닫기
              </button>
              <button
                type="button"
                className={hasApiKey ? 'zsm-btn zsm-btn-primary' : 'zsm-btn zsm-btn-secondary'}
                data-testid="zsm-recheck-key-btn"
                onClick={onRecheckKey}
                disabled={isBusy}
              >
                키 입력 완료 · 다시 확인
              </button>
              <button
                type="button"
                className={hasApiKey ? 'zsm-btn zsm-btn-secondary' : 'zsm-btn zsm-btn-primary'}
                data-testid="zsm-open-settings-btn"
                onClick={onOpenSettings}
              >
                설정에서 API 키 입력
              </button>
            </>
          ) : (
            <>
              <button
                type="button"
                className="zsm-btn zsm-btn-ghost"
                data-testid="zsm-consent-decline"
                onClick={onDecline}
                disabled={isBusy}
              >
                거절
              </button>
              <button
                type="button"
                className="zsm-btn zsm-btn-primary"
                data-testid="zsm-consent-accept"
                onClick={onAcceptConsent}
                disabled={isBusy}
              >
                동의하고 시작
              </button>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
