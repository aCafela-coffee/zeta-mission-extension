import React, { useMemo, useState } from 'react';
import type { AchievementRecord } from '../../shared/types';

interface HistoryPanelProps {
  achievements: AchievementRecord[];
  hasActiveMission?: boolean;
  onDelete: (achievementId: string) => void;
  onStartMission: () => void;
}

function formatAchievedAt(timestamp: number): string {
  try {
    return new Intl.DateTimeFormat('ko-KR', {
      month: 'short',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    }).format(new Date(timestamp));
  } catch {
    return new Date(timestamp).toLocaleString();
  }
}

function CharacterAvatar({ name, avatarUrl }: { name: string; avatarUrl?: string }) {
  const [imgFailed, setImgFailed] = useState(false);
  const initial = (name.trim().charAt(0) || '?').toUpperCase();

  if (avatarUrl && !imgFailed) {
    return (
      <img
        className="zsm-avatar"
        src={avatarUrl}
        alt={`${name} 프로필`}
        loading="lazy"
        referrerPolicy="no-referrer"
        onError={() => setImgFailed(true)}
      />
    );
  }

  return (
    <span className="zsm-avatar-fallback" aria-hidden="true">
      {initial}
    </span>
  );
}

export function HistoryPanel({
  achievements,
  hasActiveMission = false,
  onDelete,
  onStartMission,
}: HistoryPanelProps) {
  const sorted = useMemo(
    () => [...achievements].sort((a, b) => b.achievedAt - a.achievedAt),
    [achievements],
  );

  if (sorted.length === 0) {
    return (
      <div className="zsm-history-tab" data-testid="zsm-history-panel" aria-label="미션 달성 기록">
        <div className="zsm-empty-state">
          <div className="zsm-empty-icon" aria-hidden="true">
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none">
              <path
                d="M12 3.5L14.3 9.2L20 11.5L14.3 13.8L12 19.5L9.7 13.8L4 11.5L9.7 9.2L12 3.5Z"
                fill="currentColor"
              />
            </svg>
          </div>
          <p className="zsm-empty-title">아직 달성한 미션이 없어요</p>
          {hasActiveMission ? (
            <p className="zsm-empty-desc">
              현재 진행 중인 미션을 달성하면 여기에 기념 카드가 쌓여요.
            </p>
          ) : (
            <>
              <p className="zsm-empty-desc">
                현재 채팅방에서 미션 3개를 받아 대화를 이어가면 달성 순간의 답변이 기념 카드로
                저장돼요.
              </p>
              <button
                type="button"
                className="zsm-btn zsm-btn-primary zsm-btn-sm"
                data-testid="zsm-history-start-btn"
                onClick={onStartMission}
              >
                미션 시작하기
              </button>
            </>
          )}
        </div>
      </div>
    );
  }

  return (
    <div className="zsm-history-tab" data-testid="zsm-history-panel" aria-label="미션 달성 기록">
      <div className="zsm-history-list" role="list" aria-label="달성 기념 카드 목록">
        {sorted.map((record) => (
          <article
            key={record.id}
            role="listitem"
            className="zsm-history-card"
            data-testid="zsm-history-item"
          >
            <div className="zsm-history-card-top">
              <div className="zsm-character-row">
                <CharacterAvatar
                  name={record.characterName}
                  avatarUrl={record.characterAvatarUrl}
                />
                <div className="zsm-character-meta">
                  <span className="zsm-character-name">{record.characterName}</span>
                  <span className="zsm-history-date">
                    {formatAchievedAt(record.achievedAt)} · {Math.max(1, record.turnsTaken)}턴
                  </span>
                </div>
              </div>

              <button
                type="button"
                className="zsm-btn zsm-btn-ghost zsm-btn-xs"
                data-testid="zsm-history-delete"
                aria-label={`${record.missionDescription} 기록 삭제`}
                onClick={() => onDelete(record.id)}
              >
                삭제
              </button>
            </div>

            <div className="zsm-history-mission-meta">
              <p className="zsm-history-mission-desc">{record.missionDescription}</p>
            </div>

            <blockquote className="zsm-quote-box">{record.achievedReply}</blockquote>
          </article>
        ))}
      </div>
    </div>
  );
}
