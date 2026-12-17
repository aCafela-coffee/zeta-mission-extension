import React, { useEffect, useRef, useState } from 'react';
import { getPostBoundaryMessages } from '../../core/turnCounter';
import type {
  CriterionScore,
  DebugEvaluationSnapshot,
  DebugLogEntry,
  MissionEvaluationItem,
  ObservedMessage,
  RoomMissionState,
} from '../../shared/types';

interface DebugPanelProps {
  roomId: string;
  source: 'pingpong-frame' | 'top-frame' | 'none';
  messages: ObservedMessage[];
  isStreaming: boolean;
  roomState: RoomMissionState;
  lastDebugEval: DebugEvaluationSnapshot | null;
  debugLogs: DebugLogEntry[];
  onForceReevaluate: () => void;
}

function formatTime(timestamp: number): string {
  const date = new Date(timestamp);
  const hh = String(date.getHours()).padStart(2, '0');
  const mm = String(date.getMinutes()).padStart(2, '0');
  const ss = String(date.getSeconds()).padStart(2, '0');
  return `${hh}:${mm}:${ss}`;
}

function truncateText(text: string, maxLen = 72): string {
  const normalized = text.replace(/\s+/g, ' ').trim();
  if (normalized.length <= maxLen) return normalized;
  return `${normalized.slice(0, maxLen)}…`;
}

function formatRoleLabel(role: ObservedMessage['role']): string {
  if (role === 'character') return 'char';
  if (role === 'user') return 'user';
  return 'narr';
}

function explainVerdict(item: MissionEvaluationItem): string {
  if (item.reason) return item.reason;

  const successScores = item.scores.filter((s) => s.group === 'success');
  const failureScores = item.scores.filter((s) => s.group === 'failure');
  const invalidScores = item.scores.filter((s) => s.group === 'invalid');

  if (item.verdict === 'success') {
    return `성공 조건 ${successScores.length}개 모두 ≥0.90 충족, 금지/무효 조건 해당 없음`;
  }
  if (item.verdict === 'failure') {
    const hit = failureScores.find((s) => s.polarity === 'true');
    return hit
      ? `금지 조건 충족 (noul=${hit.probability.toFixed(3)} ≥ 0.90)`
      : '금지 조건 충족으로 실패 판정';
  }
  if (item.verdict === 'invalid') {
    const hit = invalidScores.find((s) => s.polarity === 'true');
    return hit
      ? `무효 조건 감지 (noul=${hit.probability.toFixed(3)} ≥ 0.90) — 답변 건너뜀`
      : '대리 서술/메타 명령으로 무효 판정';
  }

  const uncertainCount = item.scores.filter((s) => s.polarity === 'uncertain').length;
  const unmetSuccess = successScores.filter((s) => s.polarity !== 'true').length;
  if (unmetSuccess > 0) {
    return `성공 조건 ${unmetSuccess}/${successScores.length}개 미달 (불확실 ${uncertainCount}건)`;
  }
  if (uncertainCount > 0) {
    return `금지/무효 조건 중 불확실(0.10~0.90) ${uncertainCount}건 존재 — 보수적 유지`;
  }
  return item.reason || '조건 미충족으로 진행 유지';
}

function formatProbabilityBadge(score: CriterionScore): string {
  return `noul: ${score.probability.toFixed(3)} (${score.polarity})`;
}

async function copyTextToClipboard(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // Shadow DOM 또는 포커스 제약으로 Clipboard API 실패 시 textarea 폴백 사용
  }

  try {
    const textarea = document.createElement('textarea');
    textarea.value = text;
    textarea.setAttribute('readonly', '');
    textarea.style.position = 'fixed';
    textarea.style.opacity = '0';
    textarea.style.pointerEvents = 'none';
    document.body.appendChild(textarea);
    textarea.select();
    const ok = document.execCommand('copy');
    document.body.removeChild(textarea);
    return ok;
  } catch {
    return false;
  }
}

export function DebugPanel({
  roomId,
  source,
  messages,
  isStreaming,
  roomState,
  lastDebugEval,
  debugLogs,
  onForceReevaluate,
}: DebugPanelProps) {
  const [copied, setCopied] = useState(false);
  const copyTimerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
    };
  }, []);

  const activeMissions = roomState.missions.filter((m) => m.status === 'active');
  const refMission =
    activeMissions.length > 0
      ? activeMissions.reduce((earliest, current) =>
          current.boundaryIndex < earliest.boundaryIndex ? current : earliest,
        )
      : roomState.missions[0];

  const boundaryMessageId = refMission ? refMission.boundaryMessageId : null;
  const boundaryIndex = refMission ? refMission.boundaryIndex : -1;
  const postBoundaryInfo = refMission
    ? getPostBoundaryMessages(messages, boundaryMessageId, boundaryIndex)
    : null;

  const sortedMessages = [...messages].sort((a, b) => a.index - b.index);
  const recentMessages = sortedMessages.slice(-6);
  const hasFinalizedCharReply = sortedMessages.some(
    (msg) => msg.role === 'character' && msg.isFinalized,
  );
  const canForceReeval =
    activeMissions.length > 0 &&
    hasFinalizedCharReply &&
    !roomState.isEvaluating &&
    roomState.phase !== 'generating';

  const handleCopyDiagnosticJson = async () => {
    // 보안 경계: API 키나 인증 정보는 절대 진단 JSON에 포함하지 않는다.
    const diagnosticPayload = {
      exportedAt: new Date().toISOString(),
      roomId,
      source,
      phase: roomState.phase,
      isStreaming,
      isEvaluating: roomState.isEvaluating,
      observedCount: messages.length,
      boundary: refMission
        ? {
            boundaryMessageId,
            boundaryIndex,
            hasCompleteContext: postBoundaryInfo?.hasCompleteContext ?? null,
            postBoundaryCount: postBoundaryInfo?.messages.length ?? 0,
          }
        : null,
      lastEvaluated: {
        messageId: roomState.lastEvaluatedMessageId,
        messageVersion: roomState.lastEvaluatedMessageVersion,
      },
      recentMessages: recentMessages.map((msg) => ({
        index: msg.index,
        id: msg.id,
        role: msg.role,
        version: msg.version,
        isFinalized: msg.isFinalized,
        text: truncateText(msg.text, 160),
      })),
      missions: roomState.missions.map((m) => ({
        id: m.id,
        description: m.description,
        status: m.status,
        lastVerdict: m.lastVerdict,
        elapsedTurns: m.elapsedTurns,
        boundaryMessageId: m.boundaryMessageId,
        boundaryIndex: m.boundaryIndex,
        successCriteria: m.successCriteria,
        failureCriteria: m.failureCriteria,
        invalidCriteria: m.invalidCriteria,
      })),
      lastEvaluation: lastDebugEval,
      logs: debugLogs.map((entry) => ({
        time: formatTime(entry.at),
        event: entry.event,
        detail: entry.detail,
      })),
    };

    const ok = await copyTextToClipboard(JSON.stringify(diagnosticPayload, null, 2));
    if (ok) {
      setCopied(true);
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
      copyTimerRef.current = window.setTimeout(() => {
        setCopied(false);
        copyTimerRef.current = null;
      }, 1800);
    }
  };

  return (
    <div className="zsm-debug-tab" data-testid="zsm-debug-panel" aria-label="미션 디버그 패널">
      <div className="zsm-debug-actions">
        <button
          type="button"
          className="zsm-btn zsm-btn-primary zsm-btn-xs"
          data-testid="zsm-debug-reeval-btn"
          disabled={!canForceReeval}
          onClick={onForceReevaluate}
          title={
            activeMissions.length === 0
              ? '진행 중인 미션이 있어야 재판정할 수 있어요.'
              : !hasFinalizedCharReply
                ? '확정된 캐릭터 답변이 아직 없어요.'
                : '마지막 확정 캐릭터 답변을 즉시 재판정합니다.'
          }
        >
          {roomState.isEvaluating ? '판정 중…' : '마지막 답변 즉시 재판정'}
        </button>

        <button
          type="button"
          className="zsm-btn zsm-btn-secondary zsm-btn-xs"
          data-testid="zsm-debug-copy-btn"
          onClick={() => void handleCopyDiagnosticJson()}
        >
          {copied ? '복사됨' : '진단 JSON 복사'}
        </button>
      </div>

      <div className="zsm-debug-scroll">
        {/* 1) 관찰 상태 */}
        <section className="zsm-debug-section" aria-label="관찰 상태">
          <h3 className="zsm-debug-heading">1. 관찰 상태</h3>
          <dl className="zsm-debug-kv">
            <div>
              <dt>roomId</dt>
              <dd className="zsm-mono">{roomId || '-'}</dd>
            </div>
            <div>
              <dt>source</dt>
              <dd className="zsm-mono">{source}</dd>
            </div>
            <div>
              <dt>메시지</dt>
              <dd className="zsm-mono">{messages.length}건</dd>
            </div>
            <div>
              <dt>boundary</dt>
              <dd className="zsm-mono">
                {refMission ? `${boundaryMessageId ?? 'null'} (#${boundaryIndex})` : '미설정'}
              </dd>
            </div>
            <div>
              <dt>completeCtx</dt>
              <dd className="zsm-mono">
                {postBoundaryInfo ? String(postBoundaryInfo.hasCompleteContext) : '-'}
              </dd>
            </div>
            <div>
              <dt>스트리밍 / 판정</dt>
              <dd className="zsm-mono">
                {isStreaming ? 'streaming' : 'idle'} / {roomState.isEvaluating ? 'eval' : 'idle'}
              </dd>
            </div>
          </dl>

          {recentMessages.length > 0 ? (
            <ul className="zsm-debug-msg-list">
              {recentMessages.map((msg) => (
                <li key={`${msg.id}-${msg.index}`} className="zsm-debug-msg-row">
                  <span className="zsm-mono zsm-debug-msg-meta">
                    #{msg.index} | {formatRoleLabel(msg.role)} | {msg.isFinalized ? '확정' : '스트리밍'}
                  </span>
                  <span className="zsm-debug-msg-text">{truncateText(msg.text, 64)}</span>
                </li>
              ))}
            </ul>
          ) : (
            <p className="zsm-debug-empty">관찰된 메시지가 아직 없어요.</p>
          )}
        </section>

        {/* 2) 마지막 판정 상세 */}
        <section className="zsm-debug-section" aria-label="마지막 판정 상세">
          <h3 className="zsm-debug-heading">2. 마지막 판정 상세</h3>
          {lastDebugEval ? (
            <div className="zsm-debug-eval-wrap">
              <div className="zsm-debug-eval-meta">
                <span className="zsm-mono">
                  [{formatTime(lastDebugEval.evaluatedAt)}] {lastDebugEval.messageId} v
                  {lastDebugEval.messageVersion}
                </span>
                <span className="zsm-mono">
                  completeCtx={String(lastDebugEval.hasCompletePostBoundaryContext)} (post{' '}
                  {lastDebugEval.postBoundaryCount}건)
                </span>
              </div>

              {lastDebugEval.ranges?.map((range) => (
                <div key={range.label} className="zsm-mono">
                  {range.label} {range.lastMessageNumber ? `#${range.firstMessageNumber}~#${range.lastMessageNumber}` : '미전송'}
                  {' '}{range.complete ? '완전' : `보류 (${range.issue})`}
                </div>
              ))}
              <p className="zsm-debug-eval-target">{truncateText(lastDebugEval.targetText, 96)}</p>

              {lastDebugEval.error && (
                <p className="zsm-debug-eval-error" role="alert">
                  오류: {lastDebugEval.error}
                </p>
              )}

              {lastDebugEval.results.map((item) => {
                const mission = roomState.missions.find((m) => m.id === item.missionId);
                return (
                  <div key={item.missionId} className="zsm-debug-mission-card">
                    <div className="zsm-debug-mission-head">
                      <span className="zsm-debug-mission-desc">
                        {mission ? mission.description : item.missionId}
                      </span>
                      <span
                        className={`zsm-debug-verdict zsm-debug-verdict--${item.verdict}`}
                      >
                        {item.verdict}
                      </span>
                    </div>

                    <p className="zsm-debug-mission-why">{explainVerdict(item)}</p>

                    {item.scores.length > 0 && (
                      <ul className="zsm-debug-score-list">
                        {item.scores.map((score) => (
                          <li key={score.key} className="zsm-debug-score-row">
                            <span className="zsm-debug-score-criterion">
                              <span
                                className={`zsm-debug-group zsm-debug-group--${score.group}`}
                              >
                                [{score.group}]
                              </span>{' '}
                              {score.criterion}
                            </span>
                            <span
                              className={`zsm-mono zsm-debug-prob zsm-debug-prob--${score.polarity}`}
                            >
                              {formatProbabilityBadge(score)}
                            </span>
                          </li>
                        ))}
                      </ul>
                    )}
                  </div>
                );
              })}
            </div>
          ) : (
            <div className="zsm-debug-eval-wrap">
              <p className="zsm-debug-empty">아직 실행된 판정이 없어요.</p>
              {roomState.missions.length > 0 && (
                <div className="zsm-debug-criteria-preview">
                  {roomState.missions.map((mission) => (
                    <div key={mission.id} className="zsm-debug-mission-card">
                      <div className="zsm-debug-mission-head">
                        <span className="zsm-debug-mission-desc">{mission.description}</span>
                        <span className="zsm-mono zsm-debug-verdict zsm-debug-verdict--in_progress">
                          {mission.status}
                        </span>
                      </div>
                      <ul className="zsm-debug-score-list">
                        {mission.successCriteria.map((c, idx) => (
                          <li key={`s-${idx}`} className="zsm-debug-score-row">
                            <span className="zsm-debug-score-criterion">
                              <span className="zsm-debug-group zsm-debug-group--success">
                                [success]
                              </span>{' '}
                              {c}
                            </span>
                          </li>
                        ))}
                        {mission.failureCriteria.map((c, idx) => (
                          <li key={`f-${idx}`} className="zsm-debug-score-row">
                            <span className="zsm-debug-score-criterion">
                              <span className="zsm-debug-group zsm-debug-group--failure">
                                [failure]
                              </span>{' '}
                              {c}
                            </span>
                          </li>
                        ))}
                        {mission.invalidCriteria.map((c, idx) => (
                          <li key={`i-${idx}`} className="zsm-debug-score-row">
                            <span className="zsm-debug-score-criterion">
                              <span className="zsm-debug-group zsm-debug-group--invalid">
                                [invalid]
                              </span>{' '}
                              {c}
                            </span>
                          </li>
                        ))}
                      </ul>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}
        </section>

        {/* 3) 최근 이벤트·스킵 로그 */}
        <section className="zsm-debug-section" aria-label="최근 이벤트 및 스킵 로그">
          <h3 className="zsm-debug-heading">3. 최근 이벤트·스킵 로그 ({debugLogs.length}/12)</h3>
          {debugLogs.length > 0 ? (
            <ul className="zsm-debug-log-list">
              {debugLogs.map((entry, index) => (
                <li key={`${entry.at}-${index}`} className="zsm-debug-log-row">
                  <span className="zsm-mono zsm-debug-log-time">[{formatTime(entry.at)}]</span>
                  <span className="zsm-debug-log-event">{entry.event}</span>
                  <span className="zsm-debug-log-detail">— {entry.detail}</span>
                </li>
              ))}
            </ul>
          ) : (
            <p className="zsm-debug-empty">기록된 이벤트가 없어요.</p>
          )}
        </section>
      </div>
    </div>
  );
}
