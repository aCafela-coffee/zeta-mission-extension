import React from 'react';
import type { RoomMissionItem, RoomMissionState } from '../../shared/types';

interface ActiveMissionCardProps {
  roomState: RoomMissionState;
  regeneratingMissionIds: readonly string[];
  onGenerate: () => void;
  onRevealHint: (missionId: string) => void;
  onRegenerateMission: (missionId: string) => void;
  onReroll: () => void;
  onRetry: () => void;
  onOpenSettings: () => void;
}

function getSummaryCounts(missions: RoomMissionItem[]) {
  let active = 0;
  let succeeded = 0;
  let failed = 0;

  for (const mission of missions) {
    if (mission.status === 'active') active += 1;
    else if (mission.status === 'succeeded') succeeded += 1;
    else if (mission.status === 'failed') failed += 1;
  }

  return { total: missions.length, active, succeeded, failed };
}

function formatToolbarSummary(missions: RoomMissionItem[]): string {
  const { total, active, succeeded } = getSummaryCounts(missions);
  if (total === 0) return '';
  if (active === 0) {
    if (succeeded === total) return `${total}/${total} 달성 · 모두 완료`;
    if (succeeded > 0) return `${succeeded}/${total} 달성 · 모두 완료`;
    return '모두 완료';
  }
  if (succeeded > 0) {
    return `${succeeded}/${total} 달성`;
  }
  return `${active}개 진행 중`;
}

function MissionStatusBadge({ status }: { status: RoomMissionItem['status'] }) {
  if (status === 'active') {
    return (
      <span className="zsm-mission-badge zsm-mission-badge--active">
        <span className="zsm-mission-badge-dot" aria-hidden="true" />
        진행 중
      </span>
    );
  }
  if (status === 'succeeded') {
    return (
      <span className="zsm-mission-badge zsm-mission-badge--succeeded">
        <svg width="11" height="11" viewBox="0 0 24 24" fill="none" aria-hidden="true">
          <path
            d="M5 12.5L9.5 17L19 7.5"
            stroke="currentColor"
            strokeWidth="2.6"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
        달성
      </span>
    );
  }
  return <span className="zsm-mission-badge zsm-mission-badge--failed">실패</span>;
}

export function ActiveMissionCard({
  roomState,
  regeneratingMissionIds,
  onGenerate,
  onRevealHint,
  onRegenerateMission,
  onReroll,
  onRetry,
  onOpenSettings,
}: ActiveMissionCardProps) {
  const missions = roomState.missions;
  const focusHintId = React.useRef<string | null>(null);

  const isGenerating = roomState.phase === 'generating';
  const isInitialLoading = isGenerating && missions.length === 0;
  const error = roomState.error;
  const needsSettings = Boolean(
    error && (error.requiresSettings || error.code === 'MISSING_KEY' || error.code === 'INVALID_KEY'),
  );
  const canRetry = Boolean(error && (error.retryable || roomState.pendingRetryTarget));

  const renderErrorBanner = () => {
    if (!error) return null;
    return (
      <div className="zsm-board-error-wrap">
        <div className="zsm-error-banner" data-testid="zsm-error-banner" role="alert">
          <p className="zsm-error-text">{error.message}</p>
          <div className="zsm-error-actions">
            {canRetry && (
              <button
                type="button"
                className="zsm-btn zsm-btn-secondary zsm-btn-xs"
                data-testid="zsm-retry-btn"
                onClick={onRetry}
                disabled={isGenerating || roomState.isEvaluating || regeneratingMissionIds.length > 0}
              >
                다시 시도
              </button>
            )}
            {needsSettings && (
              <button
                type="button"
                className="zsm-btn zsm-btn-primary zsm-btn-xs"
                data-testid="zsm-open-settings-btn"
                onClick={onOpenSettings}
              >
                API 키 설정
              </button>
            )}
          </div>
        </div>
      </div>
    );
  };

  // 최초 생성 중: 스켈레톤 3개 표시
  if (isInitialLoading) {
    return (
      <div
        className="zsm-missions-tab zsm-missions-tab--loading"
        data-testid="zsm-active-card"
        aria-label="미션 준비 중"
        aria-busy="true"
      >
        <div className="zsm-loading-note">
          <span className="zsm-spinner" aria-hidden="true" />
          <span>대화에 어울리는 미션 3개를 준비하고 있어요…</span>
        </div>

        <div className="zsm-board-skeleton-list" aria-hidden="true">
          {[0, 1, 2].map((index) => (
            <div key={index} className="zsm-board-skeleton-row">
              <div className="zsm-board-skeleton-head">
                <div className="zsm-skeleton-line zsm-skeleton-line--badge" />
              </div>
              <div className="zsm-skeleton-line zsm-skeleton-line--long" />
              <div className="zsm-skeleton-line zsm-skeleton-line--mid" />
            </div>
          ))}
        </div>
      </div>
    );
  }

  // 대기/빈 상태 (최초 진입 또는 최초 생성 오류 후)
  if (missions.length === 0) {
    return (
      <div className="zsm-missions-tab" data-testid="zsm-active-card" aria-label="미션 대기 상태">
        {renderErrorBanner()}

        <div className="zsm-empty-state">
          <div className="zsm-empty-icon" aria-hidden="true">
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none">
              <path
                d="M12 3.5L14.3 9.2L20 11.5L14.3 13.8L12 19.5L9.7 13.8L4 11.5L9.7 9.2L12 3.5Z"
                fill="currentColor"
              />
            </svg>
          </div>
          <p className="zsm-empty-title">진행 중인 미션이 없어요</p>
          <p className="zsm-empty-desc">
            현재 대화 흐름에 어울리는 미션 3개를 받아 자연스럽게 도전해 보세요.
          </p>
          <button
            type="button"
            className="zsm-btn zsm-btn-primary zsm-btn-sm"
            data-testid="zsm-generate-btn"
            onClick={onGenerate}
          >
            미션 3개 받기
          </button>
        </div>
      </div>
    );
  }

  const { active: activeCount } = getSummaryCounts(missions);
  const toolbarSummary = formatToolbarSummary(missions);

  return (
    <div className="zsm-missions-tab" data-testid="zsm-active-card" aria-label="미션 목록">
      <div className="zsm-missions-toolbar">
        <div className="zsm-missions-toolbar-left">
          {toolbarSummary && (
            <span className="zsm-status-chip zsm-status-chip--muted">{toolbarSummary}</span>
          )}
          {isGenerating && (
            <span className="zsm-status-chip">
              <span className="zsm-spinner zsm-spinner--xs" aria-hidden="true" /> 생성 중…
            </span>
          )}
          {!isGenerating && roomState.isEvaluating && (
            <span className="zsm-status-chip">
              <span className="zsm-spinner zsm-spinner--xs" aria-hidden="true" /> 판정 중…
            </span>
          )}
        </div>

        <button
          type="button"
          className="zsm-btn zsm-btn-secondary zsm-btn-xs"
          data-testid="zsm-reroll-btn"
          onClick={onReroll}
          disabled={isGenerating}
        >
          전체 재생성
        </button>
      </div>

      {renderErrorBanner()}

      <div className="zsm-board-list" role="list" aria-label="미션 항목">
        {missions.map((mission, index) => {
          const isActive = mission.status === 'active';
          const isSucceeded = mission.status === 'succeeded';
          const isFailed = mission.status === 'failed';
          const isRegeneratingThis = regeneratingMissionIds.includes(mission.id);
          const canRegenerate = isActive || isFailed;

          return (
            <article
              key={mission.id}
              role="listitem"
              className={`zsm-mission-item zsm-mission-item--${mission.status}${
                isRegeneratingThis ? ' zsm-mission-item--regenerating' : ''
              }`}
              data-testid="zsm-mission-item"
              data-mission-status={mission.status}
              aria-busy={isRegeneratingThis || undefined}
            >
              <div className="zsm-mission-item-head">
                <MissionStatusBadge status={mission.status} />
                {isSucceeded && (
                  <span className="zsm-status-chip zsm-status-chip--success">
                    {Math.max(1, mission.elapsedTurns)}턴
                  </span>
                )}
              </div>

              <p className="zsm-mission-item-desc" data-testid="zsm-mission-item-desc">
                {mission.description}
              </p>

              {isActive && mission.hintRevealed && mission.hint && (
                <div
                  className="zsm-hint-box zsm-hint-box--compact"
                  data-testid="zsm-hint-box"
                  role="note"
                  aria-label={`미션 ${index + 1} 힌트`}
                  tabIndex={-1}
                  ref={(element) => {
                    // 사라지는 힌트 버튼의 포커스만 옮기고, 방 복원 시에는 포커스를 빼앗지 않는다.
                    if (element && focusHintId.current === mission.id) {
                      focusHintId.current = null;
                      element.focus({ preventScroll: true });
                    }
                  }}
                >
                  <span className="zsm-hint-label">힌트</span>
                  <span>{mission.hint}</span>
                </div>
              )}

              {isActive && mission.lastVerdict === 'invalid' && (
                <div className="zsm-inline-note zsm-inline-note--compact" role="note">
                  대리 서술이나 메타 명령으로 보인 답변은 건너뛰고 계속 진행해요.
                </div>
              )}

              {isActive && mission.contextHold && (
                <div className="zsm-inline-note zsm-inline-note--compact" role="note">
                  {{
                    missing_history: '위로 스크롤해 이전 대화를 불러오면 다시 판정해요.',
                    missing_user: '위로 스크롤해 직전 내 메시지를 불러오면 다시 판정해요.',
                    window_limit: '대화가 판정 범위를 넘었어요. 미션을 재생성해 주세요.',
                    message_too_long: '메시지가 너무 길어 전체 내용을 확인할 수 없어요. 미션을 재생성해 주세요.',
                  }[mission.contextHold.reason]}
                </div>
              )}

              {isSucceeded && mission.achievedReplyText && (
                <blockquote
                  className="zsm-mission-achieved-snippet"
                  aria-label={`미션 ${index + 1} 달성 답변`}
                >
                  {mission.achievedReplyText}
                </blockquote>
              )}

              {isFailed && (
                <p className="zsm-mission-failed-note" role="status">
                  {mission.failureSummary ||
                    '미션 설명에 명시된 금지 조건에 해당해 이 미션이 종료되었어요.'}
                </p>
              )}

              {canRegenerate && (
                <div className="zsm-mission-item-actions">
                  <div className="zsm-mission-item-actions-left">
                    {isActive && !mission.hintRevealed && mission.hint && (
                      <button
                        type="button"
                        className="zsm-btn zsm-btn-secondary zsm-btn-xs"
                        data-testid="zsm-hint-btn"
                        disabled={isRegeneratingThis}
                        onClick={() => {
                          focusHintId.current = mission.id;
                          onRevealHint(mission.id);
                        }}
                      >
                        힌트 보기
                      </button>
                    )}
                  </div>

                  <div className="zsm-mission-item-actions-right">
                    <button
                      type="button"
                      className="zsm-btn zsm-btn-ghost zsm-btn-xs"
                      data-testid="zsm-regenerate-btn"
                      disabled={isGenerating || isRegeneratingThis}
                      onClick={() => onRegenerateMission(mission.id)}
                    >
                      {isRegeneratingThis ? (
                        <>
                          <span className="zsm-spinner zsm-spinner--xs" aria-hidden="true" />
                          재생성 중…
                        </>
                      ) : (
                        '재생성'
                      )}
                    </button>
                  </div>
                </div>
              )}
            </article>
          );
        })}
      </div>

      {activeCount === 0 && (
        <div className="zsm-board-footer">
          <div className="zsm-board-footer-completed">
            <span className="zsm-board-footer-hint">이번 미션 3개가 마무리되었어요</span>
            <button
              type="button"
              className="zsm-btn zsm-btn-primary zsm-btn-xs"
              data-testid="zsm-new-set-btn"
              onClick={onReroll}
              disabled={isGenerating}
            >
              새 미션 3개 받기
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
