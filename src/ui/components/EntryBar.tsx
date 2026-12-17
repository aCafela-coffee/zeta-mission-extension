import React from 'react';

interface EntryBarProps {
  popoverOpen: boolean;
  isBusy: boolean;
  hasError: boolean;
  isCelebrating: boolean;
  activeCount: number;
  succeededCount: number;
  totalMissions: number;
  onTogglePopover: () => void;
}

export function EntryBar({
  popoverOpen,
  isBusy,
  hasError,
  isCelebrating,
  activeCount,
  succeededCount,
  totalMissions,
  onTogglePopover,
}: EntryBarProps) {
  const showProgressLabel = succeededCount > 0 && totalMissions > 0;
  const label = showProgressLabel ? `미션 ${succeededCount}/${totalMissions}` : '미션';

  const statusIndicator = isBusy ? (
    <span className="zsm-spinner zsm-spinner--xs" aria-hidden="true" />
  ) : hasError ? (
    <span className="zsm-status-dot zsm-status-dot--error" aria-hidden="true" />
  ) : isCelebrating ? (
    <span className="zsm-status-dot zsm-status-dot--success" aria-hidden="true" />
  ) : activeCount > 0 ? (
    <span className="zsm-status-dot" aria-hidden="true" />
  ) : null;

  const ariaLabel = isBusy
    ? '미션 패널 (처리 중)'
    : hasError
      ? '미션 패널 (확인 필요)'
      : showProgressLabel
        ? `미션 패널 (${totalMissions}개 중 ${succeededCount}개 달성)`
        : activeCount > 0
          ? `미션 패널 (${activeCount}개 진행 중)`
          : '미션 패널 열기';

  return (
    <div className="zsm-entry-bar" role="region" aria-label="미션 메뉴">
      <button
        type="button"
        className={`zsm-btn zsm-entry-pill${popoverOpen ? ' zsm-entry-pill--open' : ''}`}
        data-testid="zsm-entry-btn"
        aria-expanded={popoverOpen}
        aria-haspopup="dialog"
        aria-controls={popoverOpen ? 'zsm-popover' : undefined}
        aria-label={ariaLabel}
        onClick={onTogglePopover}
      >
        <span className="zsm-entry-pill-icon" aria-hidden="true">
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none">
            <path
              d="M12 2.75L14.35 8.85L20.5 11.2L14.35 13.55L12 19.65L9.65 13.55L3.5 11.2L9.65 8.85L12 2.75Z"
              fill="currentColor"
            />
            <path
              d="M19 3.5L19.8 5.6L21.9 6.4L19.8 7.2L19 9.3L18.2 7.2L16.1 6.4L18.2 5.6L19 3.5Z"
              fill="currentColor"
              opacity="0.78"
            />
          </svg>
        </span>
        <span className="zsm-entry-pill-label">{label}</span>
        {statusIndicator}
      </button>
    </div>
  );
}
