import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { StudioApiError, exportEvidence, getArtifacts } from '../shared/api';
import { Icon, InlineError, LoadingLine, StatusBadge, CopyButton } from '../shared/ui';
import type { ArtifactSummary, EnvironmentInfo, EvidenceExportResponse } from '../shared/types';

function formatTime(value: string | undefined): string {
  if (value === undefined) return '—';
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return value;
  return date.toLocaleString('zh-CN', { hour12: false });
}

function toLocalInput(date: Date): string {
  const pad = (value: number) => String(value).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(
    date.getHours(),
  )}:${pad(date.getMinutes())}`;
}

function messageOf(error: unknown): string {
  if (error instanceof StudioApiError) {
    if (error.issues.length > 0) {
      return `${error.message}：${error.issues
        .map((issue) => `${issue.path} ${issue.message}`)
        .join('；')}`;
    }
    return error.message;
  }
  return error instanceof Error ? error.message : String(error);
}

export function ArtifactsPage({
  environment,
  onOpenGenerate,
}: {
  readonly environment: EnvironmentInfo | null;
  readonly onOpenGenerate: () => void;
}) {
  const [artifacts, setArtifacts] = useState<readonly ArtifactSummary[] | null>(null);
  const [artifactsDir, setArtifactsDir] = useState<string>('');
  const [artifactsError, setArtifactsError] = useState<string | null>(null);
  const [selectedName, setSelectedName] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [sessionId, setSessionId] = useState('delivery-test');
  const [from, setFrom] = useState(() => toLocalInput(new Date(Date.now() - 24 * 60 * 60 * 1000)));
  const [to, setTo] = useState(() => toLocalInput(new Date()));
  const [outDir, setOutDir] = useState('');
  const [protectionMode, setProtectionMode] = useState<'soft' | 'hard'>('soft');
  const [exporting, setExporting] = useState(false);
  const [exportError, setExportError] = useState<string | null>(null);
  const [exportResult, setExportResult] = useState<EvidenceExportResponse | null>(null);

  const loadArtifacts = useCallback(async () => {
    setLoading(true);
    setArtifactsError(null);
    try {
      const response = await getArtifacts();
      setArtifacts(response.artifacts);
      setArtifactsDir(response.artifactsDir);
      setSelectedName((current) => {
        if (current !== null && response.artifacts.some((item) => item.artifactName === current)) {
          return current;
        }
        return response.artifacts[0]?.artifactName ?? null;
      });
    } catch (error) {
      setArtifactsError(messageOf(error));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadArtifacts();
  }, [loadArtifacts]);

  const selected = artifacts?.find((item) => item.artifactName === selectedName);

  const submitEvidence = async (event: FormEvent): Promise<void> => {
    event.preventDefault();
    setExporting(true);
    setExportError(null);
    setExportResult(null);
    try {
      const fromDate = new Date(from);
      const toDate = new Date(to);
      if (!Number.isFinite(fromDate.getTime()) || !Number.isFinite(toDate.getTime())) {
        throw new Error('请填写合法的起止时间。');
      }
      if (fromDate.getTime() > toDate.getTime()) {
        throw new Error('起始时间不能晚于结束时间。');
      }
      if (sessionId.trim() === '') throw new Error('sessionId 标签不能为空。');
      const response = await exportEvidence({
        sessionId: sessionId.trim(),
        from: fromDate.toISOString(),
        to: toDate.toISOString(),
        ...(outDir.trim() === '' ? {} : { outDir: outDir.trim() }),
        protectionMode,
      });
      setExportResult(response);
    } catch (error) {
      setExportError(messageOf(error));
    } finally {
      setExporting(false);
    }
  };

  return (
    <div>
      <header className="bm-page-head">
        <div>
          <h1 className="bm-page-title bm-page-title--compact">产物与证据</h1>
          <p className="bm-lede">
            查看生成产物、校验和、安装 /
            回滚步骤，并从本机审计链导出离线可验证的合规证据包。产物中不包含设备密钥；审计事件只在本机处理。
          </p>
        </div>
        <div className="bm-hero-card">
          <StatusBadge tone={environment?.daemon.running ? 'ok' : 'warn'}>
            {environment?.daemon.running ? 'bmd 运行中' : 'bmd 未运行'}
          </StatusBadge>
          <span className="bm-hero-number" style={{ marginTop: 'var(--space-4)' }}>
            {artifacts?.length ?? 0}
          </span>
          <p className="bm-hero-label">个已生成产物（当前本机产物目录）</p>
        </div>
      </header>

      <section className="bm-section" aria-labelledby="bm-artifacts-title" style={{ marginTop: 0 }}>
        <div className="bm-section-head">
          <h2 className="bm-section-title" id="bm-artifacts-title">
            插件产物
          </h2>
          <div style={{ display: 'flex', gap: 'var(--space-2)' }}>
            <button
              type="button"
              className="bm-button bm-button--ghost bm-button--small"
              onClick={() => void loadArtifacts()}
              disabled={loading}
            >
              <Icon name="refresh" size={14} />
              {loading ? '读取中…' : '刷新'}
            </button>
            <button type="button" className="bm-button bm-button--small" onClick={onOpenGenerate}>
              去生成
            </button>
          </div>
        </div>
        {artifactsError !== null ? <InlineError>{artifactsError}</InlineError> : null}
        <div className="bm-artifact-layout">
          <div className="bm-panel">
            <p className="bm-field-hint" style={{ marginBottom: 'var(--space-3)' }}>
              产物目录：
              {artifactsDir === '' ? (environment?.artifactsDir ?? '读取中…') : artifactsDir}
            </p>
            {artifacts === null && loading ? <LoadingLine>正在读取产物…</LoadingLine> : null}
            {artifacts !== null && artifacts.length === 0 ? (
              <div className="bm-empty">
                还没有产物。先在「生成」页生成一次，再回来查看安装与校验和。
              </div>
            ) : null}
            <div className="bm-artifact-list">
              {artifacts?.map((artifact) => (
                <button
                  type="button"
                  key={artifact.artifactName}
                  className={`bm-artifact-item${artifact.artifactName === selectedName ? ' is-selected' : ''}`}
                  onClick={() => setSelectedName(artifact.artifactName)}
                >
                  <strong>
                    {artifact.packageName} · {artifact.packageVersion}
                  </strong>
                  <span>
                    快照 v{artifact.snapshotVersion ?? '?'} · {formatTime(artifact.generatedAt)}
                  </span>
                  <span>{artifact.artifactName}</span>
                </button>
              ))}
            </div>
          </div>

          <div className="bm-panel">
            {selected === undefined ? (
              <div className="bm-empty">选择左侧产物查看校验和、安装步骤与回滚命令。</div>
            ) : (
              <>
                <div className="bm-panel-head">
                  <div>
                    <h2 className="bm-panel-title">{selected.artifactName}</h2>
                    <p className="bm-panel-sub">
                      engines.dsh {selected.engines.dsh} · {selected.fileCount} 个内容文件
                    </p>
                  </div>
                  <StatusBadge tone="ok">已校验清单</StatusBadge>
                </div>
                <dl className="bm-detail-grid">
                  <div className="bm-detail-block">
                    <dt>MANIFEST sha256</dt>
                    <dd>{selected.manifestSha256}</dd>
                  </div>
                  <div className="bm-detail-block">
                    <dt>ZIP sha256</dt>
                    <dd>{selected.zipSha256 ?? '未找到 zip'}</dd>
                  </div>
                  <div className="bm-detail-block">
                    <dt>产物目录</dt>
                    <dd>{selected.artifactDir}</dd>
                  </div>
                  <div className="bm-detail-block">
                    <dt>压缩包</dt>
                    <dd>{selected.zipPath ?? '—'}</dd>
                  </div>
                  <div className="bm-detail-block">
                    <dt>快照版本</dt>
                    <dd>{selected.snapshotVersion ?? '—'}</dd>
                  </div>
                  <div className="bm-detail-block">
                    <dt>快照到期</dt>
                    <dd>{formatTime(selected.snapshotExpiresAt)}</dd>
                  </div>
                </dl>
                <div className="bm-command-row">
                  <code className="bm-code">{selected.installPlan.installCommand}</code>
                  <CopyButton value={selected.installPlan.installCommand} label="复制安装命令" />
                </div>
                <div className="bm-command-row">
                  <code className="bm-code">{selected.installPlan.rollbackCommand}</code>
                  <CopyButton value={selected.installPlan.rollbackCommand} label="复制回滚命令" />
                </div>
                <ol className="bm-steps">
                  {selected.installPlan.steps.map((step) => (
                    <li key={step}>{step}</li>
                  ))}
                </ol>
                <p className="bm-field-hint" style={{ marginTop: 'var(--space-3)' }}>
                  安装脚本会在解压目录读取本机 %LOCALAPPDATA%\BoundaryManager\device-key.json（或
                  BM_DATA_DIR）；验签密钥不会随压缩包下发。
                </p>
              </>
            )}
          </div>
        </div>
      </section>

      <section className="bm-section" aria-labelledby="bm-evidence-title">
        <div className="bm-section-head">
          <h2 className="bm-section-title" id="bm-evidence-title">
            导出证据包
          </h2>
          <p className="bm-section-note">离线 verify 在「产物与证据」点击导出后立即执行一次。</p>
        </div>
        <div className="bm-panel">
          <div className="bm-alert bm-alert--warn" role="note">
            <Icon name="alert" size={18} />
            <p>
              <strong>sessionId 的语义（F-2）</strong>
              sessionId
              只是导出标签，不是事件过滤条件。为保持哈希链连续，事件集取所选时间范围内的连续链段，可能包含其他会话的事件；请以时间范围作为审核边界，不要把它理解为“仅该会话”。
            </p>
          </div>
          {exportError !== null ? <InlineError>{exportError}</InlineError> : null}
          <form
            className="bm-form-grid"
            style={{ marginTop: 'var(--space-4)' }}
            onSubmit={(event) => void submitEvidence(event)}
          >
            <div className="bm-field">
              <label htmlFor="bm-ev-session">导出标签（sessionId）</label>
              <input
                id="bm-ev-session"
                className="bm-input"
                value={sessionId}
                onChange={(event) => setSessionId(event.target.value)}
              />
              <p className="bm-field-hint">仅作为清单与摘要中的标签写入，不参与事件过滤。</p>
            </div>
            <div className="bm-field">
              <label htmlFor="bm-ev-protection">防护模式声明</label>
              <select
                id="bm-ev-protection"
                className="bm-select"
                value={protectionMode}
                onChange={(event) =>
                  setProtectionMode(event.target.value === 'hard' ? 'hard' : 'soft')
                }
              >
                <option value="soft">soft · 软约束（当前 v1）</option>
                <option value="hard">hard · 预留隔离宿主</option>
              </select>
            </div>
            <div className="bm-field">
              <label htmlFor="bm-ev-from">起始时间（含）</label>
              <input
                id="bm-ev-from"
                className="bm-input"
                type="datetime-local"
                value={from}
                onChange={(event) => setFrom(event.target.value)}
              />
            </div>
            <div className="bm-field">
              <label htmlFor="bm-ev-to">结束时间（含）</label>
              <input
                id="bm-ev-to"
                className="bm-input"
                type="datetime-local"
                value={to}
                onChange={(event) => setTo(event.target.value)}
              />
            </div>
            <div className="bm-field bm-field--full">
              <label htmlFor="bm-ev-out">输出目录（可选）</label>
              <input
                id="bm-ev-out"
                className="bm-input"
                value={outDir}
                placeholder="留空则写入本机数据目录的 studio/evidence/ 下"
                onChange={(event) => setOutDir(event.target.value)}
              />
              <p className="bm-field-hint">
                目录必须不存在或为空；导出后包含
                manifest、events、chain、rules.snapshot、declaration、summary、SIGNATURE。
              </p>
            </div>
            <div className="bm-field bm-field--full">
              <div>
                <button type="submit" className="bm-button bm-button--primary" disabled={exporting}>
                  <Icon name="lock" size={16} />
                  {exporting ? '导出并校验中…' : '导出并离线 verify'}
                </button>
              </div>
            </div>
          </form>
          {exportResult !== null ? (
            <div style={{ marginTop: 'var(--space-4)' }}>
              <div className="bm-panel-head">
                <div>
                  <h3 className="bm-panel-title">导出完成</h3>
                  <p className="bm-panel-sub">
                    事件 {exportResult.result.eventCount} 条 · 快照 v
                    {exportResult.result.snapshotVersion} · 标签 {exportResult.result.sessionId}
                  </p>
                </div>
                <StatusBadge tone={exportResult.verification.ok ? 'ok' : 'danger'}>
                  {exportResult.verification.ok ? '离线 verify 通过' : '离线 verify 失败'}
                </StatusBadge>
              </div>
              <div className="bm-command-row">
                <code className="bm-code">{exportResult.result.dir}</code>
                <CopyButton value={exportResult.result.dir} label="复制目录" />
              </div>
              {exportResult.verification.issues.length > 0 ? (
                <div className="bm-error" role="alert">
                  <Icon name="alert" size={16} />
                  <div>
                    <strong>verify 报告 {exportResult.verification.issues.length} 个问题</strong>
                    <ul className="bm-steps">
                      {exportResult.verification.issues.map((issue, index) => (
                        <li key={`${issue.code}-${issue.seq ?? index}`}>
                          [{issue.code}] {issue.file ?? ''}{' '}
                          {issue.seq === undefined ? '' : `seq=${issue.seq}`}：{issue.message}
                        </li>
                      ))}
                    </ul>
                  </div>
                </div>
              ) : (
                <p className="bm-field-hint" style={{ marginTop: 'var(--space-3)' }}>
                  文件 {exportResult.verification.checkedFiles}{' '}
                  个通过逐文件哈希；声明字段与事件哈希链均已重算。
                </p>
              )}
            </div>
          ) : null}
        </div>
      </section>
    </div>
  );
}
