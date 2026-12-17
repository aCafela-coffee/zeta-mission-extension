import React from 'react';
import type { RoomMissionState } from '../../shared/types';

interface CelebrationBannerProps {
  roomState: RoomMissionState;
  remainingActiveCount: number;
  onOpenHistory: () => void;
  onStartNewSet: () => void;
  onDismiss: () => void;
}

export function CelebrationBanner({
  roomState,
  remainingActiveCount,
  onOpenHistory,
  onStartNewSet,
  onDismiss,
}: CelebrationBannerProps) {
  const celebrating = roomState.celebrating;
  if (!celebrating) return null;

  const turns = Math.max(1, celebrating.turnsTaken);
  const hasRemainingActive = remainingActiveCount > 0;

  return (
    <section
      className="zsm-celebration"
      data-testid="zsm-celebration"
      role="region"
      aria-label="미션 달성"
    >
      <div className="zsm-celebration-header">
        <div className="zsm-celebration-title-col">
          <div className="zsm-celebration-badges">
            <span className="zsm-success-badge">
              <svg width="12" height="12" viewBox="0 0 24 24" fill="none" aria-hidden="true">
                <path
                  d="M5 12.5L9.5 17L19 7.5"
                  stroke="currentColor"
                  strokeWidth="2.4"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
              </svg>
              미션 달성!
            </span>
            <span className="zsm-status-chip zsm-status-chip--muted">{turns}턴 만에 달성</span>
          </div>
          <p className="zsm-celebration-desc">{celebrating.missionDescription}</p>
        </div>

        <button
          type="button"
          className="zsm-icon-btn"
          onClick={onDismiss}
          aria-label="축하 알림 닫기"
        >
          <svg width="13" height="13" viewBox="0 0 24 24" fill="none" aria-hidden="true">
            <path
              d="M6 6L18 18M18 6L6 18"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
            />
          </svg>
        </button>
      </div>

      {celebrating.achievedReplyText && (
        <blockquote className="zsm-quote-box zsm-quote-box--compact" aria-label="달성 순간의 캐릭터 답변">
          {celebrating.achievedReplyText}
        </blockquote>
      )}

      <div className="zsm-celebration-actions">
        {hasRemainingActive ? (
          <>
            <button
              type="button"
              className="zsm-btn zsm-btn-primary zsm-btn-xs"
              data-testid="zsm-celebration-dismiss"
              onClick={onDismiss}
            >
              남은 미션 계속하기
            </button>
            <button
              type="button"
              className="zsm-btn zsm-btn-secondary zsm-btn-xs"
              data-testid="zsm-celebration-history-btn"
              onClick={onOpenHistory}
            >
              기록 보기
            </button>
          </>
        ) : (
          <>
            <button
              type="button"
              className="zsm-btn zsm-btn-primary zsm-btn-xs"
              data-testid="zsm-celebration-new-btn"
              onClick={onStartNewSet}
            >
              새 미션 3개 받기
            </button>
            <button
              type="button"
              className="zsm-btn zsm-btn-secondary zsm-btn-xs"
              data-testid="zsm-celebration-history-btn"
              onClick={onOpenHistory}
            >
              기록 보기
            </button>
            <button
              type="button"
              className="zsm-btn zsm-btn-ghost zsm-btn-xs"
              data-testid="zsm-celebration-dismiss"
              onClick={onDismiss}
            >
              닫기
            </button>
          </>
        )}
      </div>
    </section>
  );
}
