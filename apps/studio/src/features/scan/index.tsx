import { useCallback, useEffect, useMemo, useState, type FormEvent } from 'react';
import type {
  ScanCustomRuleConfig,
  ScanExclusionConfig,
  ScanFinding,
  ScanLevel,
  ScanPolicyConfig,
  ScanReport,
} from '@boundary-manager/scan';
import {
  StudioApiError,
  cancelScanRun,
  configWithScanEnabled,
  getScanReport,
  getScanRun,
  getScanStatus,
  saveConfig,
  startScanRun,
  type ScanRunSummaryView,
  type ScanStatusResponse,
} from '../../shared/api';
import { Icon, InlineError, StatusBadge } from '../../shared/ui';
import type { StudioFeatureDefinition, StudioFeatureProps } from '../../shared/studio-feature';

const LEVELS: readonly ScanLevel[] = ['L0', 'L1', 'L2', 'L3', 'L4'];
const LEVEL_LABELS: Record<ScanLevel, string> = {
  L0: 'L0 提示',
  L1: 'L1 低',
  L2: 'L2 中',
  L3: 'L3 高',
  L4: 'L4 严重',
};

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

function formatTime(value: string | undefined): string {
  if (value === undefined || value === '') return '—';
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return value;
  return date.toLocaleString('zh-CN', { hour12: false });
}

function levelTone(level: ScanLevel): 'ok' | 'warn' | 'danger' | 'neutral' | 'info' {
  if (level === 'L4' || level === 'L3') return 'danger';
  if (level === 'L2') return 'warn';
  if (level === 'L1') return 'info';
  return 'neutral';
}

function statusTone(
  status: ScanRunSummaryView['status'],
): 'ok' | 'warn' | 'danger' | 'neutral' | 'info' {
  if (status === 'completed') return 'ok';
  if (status === 'running') return 'info';
  if (status === 'cancelled') return 'warn';
  return 'danger';
}

function statusLabel(status: ScanRunSummaryView['status']): string {
  if (status === 'running') return '运行中';
  if (status === 'completed') return '已完成';
  if (status === 'cancelled') return '已中断';
  return '失败';
}

function pushLabel(pushed: string): string {
  if (pushed === 'pushed') return '已推送（本地远端引用）';
  if (pushed === 'not-pushed') return '未推送（本地远端引用）';
  if (pushed === 'mixed') return '部分已推送';
  return '未知（离线）';
}

function findingLocations(finding: ScanFinding): string {
  const first = finding.locations[0];
  if (first === undefined) return '—';
  const head = `${first.file}:${first.line}:${first.column}`;
  return finding.locations.length > 1 ? `${head} 等 ${finding.locations.length} 处` : head;
}

function parseInclude(text: string): string[] {
  return text
    .split(/[\n,]+/)
    .map((item) => item.trim())
    .filter((item) => item !== '');
}

export function ScanFeaturePage({ config, onConfigChange }: StudioFeatureProps) {
  const scanEnabled = config.features?.scan === true;
  const initialScan = config.scan;

  const [mode, setMode] = useState<'blacklist' | 'whitelist'>(initialScan?.mode ?? 'blacklist');
  const [includeText, setIncludeText] = useState((initialScan?.include ?? []).join('\n'));
  const [excludes, setExcludes] = useState<ScanExclusionConfig[]>(
    (initialScan?.exclude ?? []).map((item) => ({ path: item.path, reason: item.reason })),
  );
  const [excludedRulesText, setExcludedRulesText] = useState(
    JSON.stringify(initialScan?.excludedRules ?? [], null, 2),
  );
  const [minLevel, setMinLevel] = useState<ScanLevel>(initialScan?.minLevel ?? 'L0');
  const [history, setHistory] = useState(initialScan?.history === true);
  const [entropyEnabled, setEntropyEnabled] = useState(initialScan?.entropyEnabled !== false);
  const [entropyThreshold, setEntropyThreshold] = useState(
    String(initialScan?.entropyThreshold ?? 4.0),
  );
  const [customRulesText, setCustomRulesText] = useState(
    JSON.stringify(initialScan?.rules?.custom ?? [], null, 2),
  );

  const [targetPath, setTargetPath] = useState('');
  const [showSecrets, setShowSecrets] = useState(false);
  const [reportFormat, setReportFormat] = useState<'md' | 'json' | 'sarif'>('md');
  const [rawReport, setRawReport] = useState<{ format: string; content: string } | null>(null);

  const [moduleStatus, setModuleStatus] = useState<ScanStatusResponse | null>(null);
  const [run, setRun] = useState<ScanRunSummaryView | null>(null);
  const [activeRunId, setActiveRunId] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const loadStatus = useCallback(async () => {
    try {
      setModuleStatus(await getScanStatus());
    } catch (caught) {
      setModuleStatus({ available: false, reason: messageOf(caught) });
    }
  }, []);

  useEffect(() => {
    void loadStatus();
  }, [loadStatus]);

  useEffect(() => {
    if (activeRunId === null) return undefined;
    let cancelled = false;
    let timer: number | undefined;
    const poll = async (): Promise<void> => {
      try {
        const response = await getScanRun(activeRunId);
        if (cancelled) return;
        setRun(response.run);
        if (response.run.status === 'running') {
          timer = window.setTimeout(() => void poll(), 700);
        } else {
          setActiveRunId(null);
          setBusy(null);
          if (response.run.status === 'failed') {
            setError(response.run.error ?? '扫描失败');
          } else if (response.run.status === 'cancelled') {
            setMessage('扫描已中断，返回的是部分结果报告。');
          } else {
            setMessage('扫描完成。报告默认不含明文命中值。');
          }
          void loadStatus();
        }
      } catch (caught) {
        if (!cancelled) {
          setError(messageOf(caught));
          setActiveRunId(null);
          setBusy(null);
        }
      }
    };
    void poll();
    return () => {
      cancelled = true;
      if (timer !== undefined) window.clearTimeout(timer);
    };
  }, [activeRunId, loadStatus]);

  const buildScanConfig = useCallback(():
    { ok: true; config: ScanPolicyConfig } | { ok: false } => {
    const include = parseInclude(includeText);
    const cleanedExcludes = excludes
      .map((item) => ({ path: item.path.trim(), reason: item.reason.trim() }))
      .filter((item) => item.path !== '' || item.reason !== '');
    for (const item of cleanedExcludes) {
      if (item.path === '' || item.reason === '') {
        setError('排除项必须同时填写路径与 reason（审计要求），否则不允许保存。');
        return { ok: false };
      }
    }
    const threshold = Number(entropyThreshold);
    if (!Number.isFinite(threshold)) {
      setError('熵阈值必须是数字（bits/char，默认 4.0）。');
      return { ok: false };
    }
    let custom: ScanCustomRuleConfig[] = [];
    if (customRulesText.trim() !== '') {
      let parsed: unknown;
      try {
        parsed = JSON.parse(customRulesText);
      } catch (caught) {
        setError(`自定义规则 JSON 解析失败：${messageOf(caught)}`);
        return { ok: false };
      }
      if (!Array.isArray(parsed)) {
        setError(
          '自定义规则必须是 JSON 数组，例如 [{"id":"k1","name":"项目代号","type":"keyword","pattern":"ACME"}]。',
        );
        return { ok: false };
      }
      custom = parsed as ScanCustomRuleConfig[];
    }
    let excludedRules: { id: string; reason: string }[] = [];
    if (excludedRulesText.trim() !== '') {
      let parsedRules: unknown;
      try {
        parsedRules = JSON.parse(excludedRulesText);
      } catch (caught) {
        setError(`规则排除项 JSON 解析失败：${messageOf(caught)}`);
        return { ok: false };
      }
      if (!Array.isArray(parsedRules)) {
        setError('规则排除项必须是 JSON 数组，例如 [{"id":"private-ip","reason":"测试数据"}]。');
        return { ok: false };
      }
      excludedRules = parsedRules as { id: string; reason: string }[];
    }
    if (mode === 'whitelist' && include.length === 0) {
      setError('白名单模式至少需要一条 include（路径或 glob）。');
      return { ok: false };
    }
    const base = config.scan ?? {};
    const next: ScanPolicyConfig = {
      ...base,
      mode,
      include,
      exclude: cleanedExcludes,
      excludedRules,
      entropyEnabled,
      entropyThreshold: threshold,
      history,
      minLevel,
      rules: { ...(base.rules ?? {}), custom },
    };
    return { ok: true, config: next };
  }, [
    config,
    entropyEnabled,
    entropyThreshold,
    excludedRulesText,
    excludes,
    history,
    includeText,
    minLevel,
    mode,
    customRulesText,
  ]);

  const saveSettings = async (): Promise<boolean> => {
    const built = buildScanConfig();
    if (!built.ok) return false;
    try {
      const response = await saveConfig(configWithScanEnabled(config, built.config));
      onConfigChange(response.config);
      if (
        response.scanSync !== undefined &&
        (response.scanSync.status === 'failed' || response.scanSync.status === 'unavailable')
      ) {
        setError(response.scanSync.message);
      }
      await loadStatus();
      return true;
    } catch (caught) {
      setError(messageOf(caught));
      return false;
    }
  };

  const handleSave = async (event: FormEvent): Promise<void> => {
    event.preventDefault();
    if (busy !== null) return;
    setBusy('save');
    setMessage(null);
    setError(null);
    try {
      const ok = await saveSettings();
      if (ok) setMessage('扫描设置已保存（features.scan=true）并 best-effort 同步到 bmd。');
    } finally {
      setBusy(null);
    }
  };

  const handleRun = async (): Promise<void> => {
    if (busy !== null) return;
    setMessage(null);
    setError(null);
    if (targetPath.trim() === '') {
      setError('请输入要扫描的目录或文件路径（绝对路径）。');
      return;
    }
    if (showSecrets && typeof window !== 'undefined') {
      const confirmed = window.confirm(
        '显式显示明文命中值会把明文写入报告，并写入审计链。请确认你了解风险。',
      );
      if (!confirmed) return;
    }
    setBusy('run');
    setRawReport(null);
    try {
      const built = buildScanConfig();
      if (!built.ok) {
        setBusy(null);
        return;
      }
      const saved = await saveConfig(configWithScanEnabled(config, built.config));
      onConfigChange(saved.config);
      if (
        saved.scanSync !== undefined &&
        (saved.scanSync.status === 'failed' || saved.scanSync.status === 'unavailable')
      ) {
        // 配置已保存；同步失败不一定阻塞运行（bmd 仍在时使用其已有配置），但要让用户看见。
        setError(saved.scanSync.message);
      }
      const response = await startScanRun({
        path: targetPath.trim(),
        ...(showSecrets ? { showSecrets: true, confirmShowSecrets: true } : {}),
      });
      setRun(response.run);
      if (response.run.status === 'running') {
        setActiveRunId(response.run.id);
      } else {
        setBusy(null);
      }
    } catch (caught) {
      setError(messageOf(caught));
      setBusy(null);
    }
  };

  const handleCancel = async (): Promise<void> => {
    if (activeRunId === null) return;
    try {
      await cancelScanRun(activeRunId);
      setMessage('已请求取消扫描，等待当前批次结束…');
    } catch (caught) {
      setError(messageOf(caught));
    }
  };

  const loadRawReport = async (): Promise<void> => {
    if (run === null) return;
    setBusy('report');
    setMessage(null);
    setError(null);
    try {
      const response = await getScanReport(run.id, reportFormat);
      setRawReport({ format: response.format, content: response.content });
    } catch (caught) {
      setError(messageOf(caught));
    } finally {
      setBusy(null);
    }
  };

  const report: ScanReport | undefined = run?.report;
  const progress = activeRunId !== null ? run?.progress : undefined;
  const percent = useMemo(() => {
    if (progress === undefined) return 0;
    if (typeof progress.percent === 'number') return progress.percent;
    if (progress.filesTotal > 0)
      return Math.round((progress.filesScanned / progress.filesTotal) * 100);
    return 0;
  }, [progress]);
  const rules = moduleStatus?.status?.rules ?? [];
  const customRulesCount = (initialScan?.rules?.custom ?? []).length;

  return (
    <div>
      <header className="bm-page-head">
        <div>
          <h1 className="bm-page-title bm-page-title--compact">脱敏扫描</h1>
          <p className="bm-lede">
            扫描目录/仓库（可选 git 历史）中的凭证、个人信息、内网信息、敏感文件与高熵串，按 L0–L4
            分级输出 JSON / Markdown / SARIF 报告。默认不联网、不调用外部 API；报告默认隐藏命中明文
            值，只有显式勾选「显示明文值」才会含明文并写入审计链。
          </p>
        </div>
        <div className="bm-hero-card">
          <StatusBadge tone={scanEnabled ? 'ok' : 'neutral'}>
            {scanEnabled ? '脱敏扫描已启用' : '脱敏扫描未启用'}
          </StatusBadge>
          <span className="bm-hero-number" style={{ marginTop: 'var(--space-4)' }}>
            {report === undefined ? (run?.summary?.total ?? '—') : report.summary.total}
          </span>
          <p className="bm-hero-label">
            {report === undefined ? '最近一次扫描命中' : `最近一次扫描命中（${report.status}）`}
          </p>
          <div className="bm-hero-split">
            <div className="bm-mini-stat">
              <strong>
                {moduleStatus?.available === true
                  ? (moduleStatus.status?.rulesVersion ?? 'v1')
                  : '—'}
              </strong>
              <span>规则包</span>
            </div>
            <div className="bm-mini-stat">
              <strong>
                {moduleStatus?.available === true ? (moduleStatus.status?.ruleCount ?? 0) : 0}
              </strong>
              <span>内置规则数</span>
            </div>
          </div>
        </div>
      </header>

      {!scanEnabled ? (
        <div className="bm-alert bm-alert--warn">
          <Icon name="alert" size={18} />
          <p>
            <strong>脱敏扫描尚未启用</strong>
            当前 features.scan=false。保存设置或运行扫描会自动启用 features.scan 并同步配置到 bmd。
          </p>
        </div>
      ) : null}
      {moduleStatus !== null && !moduleStatus.available ? (
        <div className="bm-alert bm-alert--warn" style={{ marginTop: 'var(--space-3)' }}>
          <Icon name="clock" size={18} />
          <p>
            <strong>bmd 不可用</strong>
            {moduleStatus.reason ?? '守护进程未运行'}；扫描运行需要本机 bmd 提供 /v1/scan/* 接口。
          </p>
        </div>
      ) : null}
      {message !== null ? (
        <div className="bm-alert" style={{ marginTop: 'var(--space-3)' }}>
          <Icon name="check" size={16} />
          <p>{message}</p>
        </div>
      ) : null}
      {error !== null ? (
        <div style={{ marginTop: 'var(--space-3)' }}>
          <InlineError>{error}</InlineError>
        </div>
      ) : null}

      <section className="bm-section" aria-labelledby="bm-scan-run-title">
        <div className="bm-section-head">
          <div>
            <h2 className="bm-section-title" id="bm-scan-run-title">
              运行扫描
            </h2>
            <p className="bm-section-note">
              扫描任务在 bmd 进程内异步执行，可轮询进度、随时取消；结果只保存在内存中，不写入磁盘。
            </p>
          </div>
          <button
            type="button"
            className="bm-button bm-button--ghost bm-button--small"
            disabled={busy !== null}
            onClick={() => void loadStatus()}
          >
            <Icon name="refresh" size={14} />
            刷新模块状态
          </button>
        </div>
        <div className="bm-panel">
          <div className="bm-form-grid">
            <div className="bm-field bm-field--full">
              <label htmlFor="bm-scan-path">扫描目标路径（目录或文件，绝对路径）</label>
              <input
                id="bm-scan-path"
                className="bm-input"
                value={targetPath}
                placeholder="例如 D:\\work\\my-project 或 C:\\Users\\name\\project"
                spellCheck={false}
                disabled={busy !== null}
                onChange={(event) => setTargetPath(event.target.value)}
              />
              <p className="bm-field-hint">
                可勾选「扫描 git 历史」同时检查历史提交中的泄露；需要目标为本地 git 仓库（离线运行
                git，不联网）。
              </p>
            </div>
          </div>
          <div className="bm-inline-form" style={{ marginTop: 'var(--space-3)' }}>
            <label className="bm-checkbox">
              <input
                type="checkbox"
                checked={history}
                disabled={busy !== null}
                onChange={(event) => setHistory(event.target.checked)}
              />
              扫描 git 历史（本地对象库）
            </label>
            <label className="bm-checkbox">
              <input
                type="checkbox"
                checked={showSecrets}
                disabled={busy !== null}
                onChange={(event) => setShowSecrets(event.target.checked)}
              />
              显式显示命中明文值（写入审计链）
            </label>
          </div>
          <div className="bm-inline-form" style={{ marginTop: 'var(--space-3)' }}>
            <button
              type="button"
              className="bm-button bm-button--primary"
              disabled={busy !== null}
              onClick={() => void handleRun()}
            >
              {busy === 'run'
                ? '启动中…'
                : activeRunId !== null
                  ? '扫描运行中…'
                  : '保存设置并开始扫描'}
            </button>
            <button
              type="button"
              className="bm-button bm-button--danger"
              disabled={activeRunId === null}
              onClick={() => void handleCancel()}
            >
              取消扫描
            </button>
            <span className="bm-field-hint">
              {showSecrets
                ? '明文值会出现在报告与页面中；该行为会先写入审计链（失败则中止）。'
                : '默认脱敏：报告只显示位置、类型、指纹与历史信息，不显示命中值。'}
            </span>
          </div>
          {progress !== undefined ? (
            <div style={{ marginTop: 'var(--space-4)' }}>
              <p className="bm-field-hint">
                阶段：{progress.phase} · 文件 {progress.filesScanned}/{progress.filesTotal} · 行{' '}
                {progress.linesScanned} · git 对象 {progress.gitObjectsScanned}
              </p>
              <progress max={100} value={percent} aria-label="扫描进度" style={{ width: '100%' }} />
            </div>
          ) : null}
          {run !== null ? (
            <p className="bm-field-hint" style={{ marginTop: 'var(--space-3)' }}>
              任务 <code>{run.id}</code> · 状态：
              <StatusBadge tone={statusTone(run.status)}>{statusLabel(run.status)}</StatusBadge> ·
              开始 {formatTime(run.startedAt)}
              {run.finishedAt === undefined ? '' : ` · 结束 ${formatTime(run.finishedAt)}`}
              {run.error === undefined ? '' : ` · 错误：${run.error}`}
            </p>
          ) : null}
        </div>
      </section>

      <section className="bm-section" aria-labelledby="bm-scan-settings-title">
        <div className="bm-section-head">
          <div>
            <h2 className="bm-section-title" id="bm-scan-settings-title">
              规则包与范围
            </h2>
            <p className="bm-section-note">
              规则包 v1（凭证类 / 个人信息 / 内网信息 / 敏感文件类型）+ 熵检测 + 自定义关键词/正则。
              白/黑名单模式与等级阈值保存到 boundary.config.yaml 的 scan 段。
            </p>
          </div>
        </div>
        <form
          className="bm-panel"
          onSubmit={(event) => void handleSave(event)}
          aria-label="扫描设置表单"
        >
          <div className="bm-form-grid">
            <div className="bm-field">
              <label htmlFor="bm-scan-mode">名单模式</label>
              <select
                id="bm-scan-mode"
                className="bm-select"
                value={mode}
                disabled={busy !== null}
                onChange={(event) =>
                  setMode(event.target.value === 'whitelist' ? 'whitelist' : 'blacklist')
                }
              >
                <option value="blacklist">黑名单（默认扫描全部，排除项必须写理由）</option>
                <option value="whitelist">白名单（只扫描给定范围，其余列为未审区）</option>
              </select>
            </div>
            <div className="bm-field">
              <label htmlFor="bm-scan-min-level">报告等级阈值</label>
              <select
                id="bm-scan-min-level"
                className="bm-select"
                value={minLevel}
                disabled={busy !== null}
                onChange={(event) => setMinLevel(event.target.value as ScanLevel)}
              >
                {LEVELS.map((level) => (
                  <option key={level} value={level}>
                    {LEVEL_LABELS[level]} 及以上
                  </option>
                ))}
              </select>
            </div>
            <div className="bm-field">
              <label htmlFor="bm-scan-entropy-threshold">熵阈值（bits/char，默认 4.0）</label>
              <input
                id="bm-scan-entropy-threshold"
                className="bm-input"
                type="number"
                step="0.1"
                min="1"
                max="8"
                value={entropyThreshold}
                disabled={busy !== null || !entropyEnabled}
                onChange={(event) => setEntropyThreshold(event.target.value)}
              />
            </div>
            <div className="bm-field">
              <label>选项</label>
              <div className="bm-inline-form" style={{ marginTop: 0 }}>
                <label className="bm-checkbox">
                  <input
                    type="checkbox"
                    checked={entropyEnabled}
                    disabled={busy !== null}
                    onChange={(event) => setEntropyEnabled(event.target.checked)}
                  />
                  启用熵检测（base64 / hex 长度 ≥ 20）
                </label>
              </div>
            </div>
            <div className="bm-field bm-field--full">
              <label htmlFor="bm-scan-include">
                白名单 include（每行一个路径或 glob，如 src/、*.ts）
              </label>
              <textarea
                id="bm-scan-include"
                className="bm-textarea"
                rows={3}
                value={includeText}
                spellCheck={false}
                disabled={busy !== null || mode !== 'whitelist'}
                onChange={(event) => setIncludeText(event.target.value)}
              />
              <p className="bm-field-hint">
                仅白名单模式生效；未覆盖的路径会在报告「未扫描路径（白名单模式）」中逐条列出。
              </p>
            </div>
            <div className="bm-field bm-field--full">
              <label>黑名单/通用排除项（每条必须有 reason）</label>
              {excludes.length === 0 ? (
                <p className="bm-field-hint">
                  还没有排除项。默认已忽略 node_modules / .git / dist 等目录并写明理由。
                </p>
              ) : (
                <div className="bm-rule-list">
                  {excludes.map((item, index) => (
                    <div className="bm-rule-item" key={`${index}-${item.path}`}>
                      <div className="bm-rule-main">
                        <input
                          className="bm-input"
                          aria-label={`排除项 ${index + 1} 路径`}
                          value={item.path}
                          placeholder="路径或 glob，如 vendor/、docs/、*.env"
                          disabled={busy !== null}
                          onChange={(event) =>
                            setExcludes((prev) =>
                              prev.map((entry, entryIndex) =>
                                entryIndex === index
                                  ? { ...entry, path: event.target.value }
                                  : entry,
                              ),
                            )
                          }
                        />
                        <input
                          className="bm-input"
                          aria-label={`排除项 ${index + 1} 理由`}
                          value={item.reason}
                          placeholder="排除理由（必填，写入报告与审计）"
                          disabled={busy !== null}
                          onChange={(event) =>
                            setExcludes((prev) =>
                              prev.map((entry, entryIndex) =>
                                entryIndex === index
                                  ? { ...entry, reason: event.target.value }
                                  : entry,
                              ),
                            )
                          }
                        />
                      </div>
                      <button
                        type="button"
                        className="bm-button bm-button--ghost bm-button--small"
                        disabled={busy !== null}
                        onClick={() =>
                          setExcludes((prev) =>
                            prev.filter((_entry, entryIndex) => entryIndex !== index),
                          )
                        }
                      >
                        移除
                      </button>
                    </div>
                  ))}
                </div>
              )}
              <div className="bm-inline-form" style={{ marginTop: 'var(--space-2)' }}>
                <button
                  type="button"
                  className="bm-button bm-button--ghost bm-button--small"
                  disabled={busy !== null}
                  onClick={() => setExcludes((prev) => [...prev, { path: '', reason: '' }])}
                >
                  <Icon name="plus" size={14} />
                  添加排除项
                </button>
              </div>
            </div>
            <div className="bm-field bm-field--full">
              <label htmlFor="bm-scan-custom-rules">自定义规则（JSON 数组：keyword / regex）</label>
              <textarea
                id="bm-scan-custom-rules"
                className="bm-textarea"
                rows={5}
                value={customRulesText}
                spellCheck={false}
                disabled={busy !== null}
                onChange={(event) => setCustomRulesText(event.target.value)}
              />
              <p className="bm-field-hint">
                示例：
                <code>
                  {'[{"id":"k1","name":"项目代号","type":"keyword","pattern":"ACME","level":"L2"}]'}
                </code>
                ；regex 可使用 flags（i/m/s）。当前配置中的自定义规则数：{customRulesCount}。
              </p>
            </div>
            <div className="bm-field bm-field--full">
              <label htmlFor="bm-scan-excluded-rules">
                按规则排除（JSON 数组：{'[{ "id", "reason" }]'}，reason 必填）
              </label>
              <textarea
                id="bm-scan-excluded-rules"
                className="bm-textarea"
                rows={3}
                value={excludedRulesText}
                spellCheck={false}
                disabled={busy !== null}
                onChange={(event) => setExcludedRulesText(event.target.value)}
              />
              <p className="bm-field-hint">
                例如排除内置规则 <code>private-ip</code> 或 <code>entropy-base64</code>；每条必须有
                reason，排除规则也会列入报告排除项。
              </p>
            </div>
          </div>
          <div className="bm-inline-form" style={{ marginTop: 'var(--space-3)' }}>
            <button type="submit" className="bm-button bm-button--primary" disabled={busy !== null}>
              {busy === 'save' ? '保存中…' : '保存扫描设置'}
            </button>
            <span className="bm-field-hint">
              保存会写入 boundary.config.yaml 并 best-effort 同步到 bmd 的 /v1/scan/config。
            </span>
          </div>
        </form>
      </section>

      <section className="bm-section" aria-labelledby="bm-scan-report-title">
        <div className="bm-section-head">
          <div>
            <h2 className="bm-section-title" id="bm-scan-report-title">
              扫描报告
            </h2>
            <p className="bm-section-note">
              默认报告只显示位置、类型、指纹与历史信息；命中值仅在本次运行显式开启 showSecrets
              时显示（并已写入审计）。
            </p>
          </div>
        </div>
        <div className="bm-panel">
          {report === undefined ? (
            <div className="bm-empty">
              {run === null
                ? '尚未运行扫描。填入目标路径并点击「保存设置并开始扫描」。'
                : run.status === 'running'
                  ? '扫描运行中，完成后这里会显示报告。'
                  : run.status === 'failed'
                    ? `扫描失败：${run.error ?? '未知错误'}`
                    : '本次扫描没有生成报告（可能已取消或失败）。'}
            </div>
          ) : (
            <>
              <div className="bm-panel-head">
                <div>
                  <h2 className="bm-panel-title">
                    命中 {report.summary.total} 条 · 用时 {report.durationMs}ms
                  </h2>
                  <p className="bm-panel-sub">
                    模式 {report.mode === 'whitelist' ? '白名单' : '黑名单'} · 阈值{' '}
                    {report.minLevel} · 状态 {report.status} · 报告含明文：
                    {report.showSecrets ? '是（显式开启）' : '否（默认脱敏）'}
                  </p>
                </div>
              </div>
              <dl className="bm-facts">
                <div className="bm-fact">
                  <dt>分级统计</dt>
                  <dd>
                    {LEVELS.map((level) => `${level}=${report.summary.byLevel[level]}`).join(' · ')}
                  </dd>
                </div>
                <div className="bm-fact">
                  <dt>覆盖范围</dt>
                  <dd>
                    文件 {report.summary.filesScanned} · 跳过 {report.summary.filesSkipped} ·
                    未扫描路径 {report.summary.unscannedPaths} · 行 {report.summary.linesScanned}
                  </dd>
                </div>
                <div className="bm-fact">
                  <dt>git 历史</dt>
                  <dd>
                    {!report.git.requested
                      ? '未请求'
                      : report.git.available
                        ? `已扫描 blob ${report.git.blobsScanned ?? 0}/${report.git.blobsTotal ?? 0}（跳过 ${report.git.blobsSkipped ?? 0}；HEAD=${report.git.headAvailable === true ? '有' : '无'}）`
                        : `不可用：${report.git.reason ?? '未知'}`}
                  </dd>
                </div>
                <div className="bm-fact">
                  <dt>网络与 LLM</dt>
                  <dd>
                    外部网络调用 {report.network.externalCalls} · LLM 复核
                    {report.llmReview.enabled
                      ? report.llmReview.performed
                        ? '已执行'
                        : '启用但未执行'
                      : '关闭（默认）'}
                  </dd>
                </div>
              </dl>

              <div className="bm-alert bm-alert--warn" style={{ marginTop: 'var(--space-4)' }}>
                <Icon name="alert" size={18} />
                <p>
                  <strong>修复强提示（置顶）</strong>
                  若命中已推送到远端，必须立即在服务商侧轮换/吊销密钥；本地历史重写（BFG / git
                  filter-repo）不能撤回已推送内容。报告末尾与 Markdown/JSON/SARIF
                  导出中包含命令模板。
                </p>
              </div>

              {report.findings.length === 0 ? (
                <div className="bm-empty" style={{ marginTop: 'var(--space-4)' }}>
                  没有达到阈值的命中项。
                </div>
              ) : (
                <div className="bm-table-wrap" style={{ marginTop: 'var(--space-4)' }}>
                  <table className="bm-table">
                    <thead>
                      <tr>
                        <th scope="col">等级</th>
                        <th scope="col">规则 / 类型</th>
                        <th scope="col">位置</th>
                        <th scope="col">上下文</th>
                        <th scope="col">历史</th>
                        {report.showSecrets ? <th scope="col">命中值（明文）</th> : null}
                      </tr>
                    </thead>
                    <tbody>
                      {report.findings.map((finding) => (
                        <tr key={`${finding.ruleId}-${finding.fingerprint}`}>
                          <td>
                            <StatusBadge tone={levelTone(finding.level)}>
                              {finding.level}
                            </StatusBadge>
                          </td>
                          <td>
                            <strong>{finding.title}</strong>
                            <div className="bm-field-hint">
                              {finding.ruleId} · {finding.category} · 出现 {finding.occurrenceCount}{' '}
                              次 · 指纹 <code>{finding.fingerprint}</code>
                            </div>
                          </td>
                          <td>
                            <code>{findingLocations(finding)}</code>
                          </td>
                          <td>{finding.context}</td>
                          <td>
                            {finding.history === undefined ? (
                              '—'
                            ) : (
                              <>
                                {finding.history.historyOnly ? (
                                  <StatusBadge tone="danger">history-only</StatusBadge>
                                ) : finding.history.inHead ? (
                                  <StatusBadge tone="info">仍在 HEAD</StatusBadge>
                                ) : (
                                  <StatusBadge tone="warn">工作树存在</StatusBadge>
                                )}
                                <div className="bm-field-hint">
                                  commits：
                                  {finding.history.commits.length === 0
                                    ? '未找到'
                                    : finding.history.commits
                                        .map((commit) => commit.slice(0, 10))
                                        .join(', ')}
                                  {finding.history.commitsTruncated === true ? '（已截断）' : ''}
                                  {' · '}
                                  {pushLabel(finding.history.pushed)}
                                </div>
                              </>
                            )}
                          </td>
                          {report.showSecrets ? (
                            <td>
                              {finding.value === undefined ? (
                                '—'
                              ) : (
                                <code style={{ wordBreak: 'break-all' }}>{finding.value}</code>
                              )}
                            </td>
                          ) : null}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}

              <div className="bm-panel" style={{ marginTop: 'var(--space-4)' }}>
                <div className="bm-panel-head">
                  <div>
                    <h2 className="bm-panel-title">报告导出</h2>
                    <p className="bm-panel-sub">
                      JSON / Markdown / SARIF 2.1.0；默认脱敏口径与页面一致。
                    </p>
                  </div>
                </div>
                <div className="bm-inline-form" style={{ marginTop: 0 }}>
                  <select
                    className="bm-select"
                    aria-label="报告格式"
                    value={reportFormat}
                    disabled={busy !== null}
                    onChange={(event) =>
                      setReportFormat(
                        event.target.value === 'json'
                          ? 'json'
                          : event.target.value === 'sarif'
                            ? 'sarif'
                            : 'md',
                      )
                    }
                  >
                    <option value="md">Markdown</option>
                    <option value="json">JSON</option>
                    <option value="sarif">SARIF 2.1.0</option>
                  </select>
                  <button
                    type="button"
                    className="bm-button bm-button--ghost"
                    disabled={busy !== null}
                    onClick={() => void loadRawReport()}
                  >
                    {busy === 'report' ? '生成中…' : '读取报告文本'}
                  </button>
                </div>
                {rawReport !== null ? (
                  <pre
                    className="bm-pre"
                    style={{ marginTop: 'var(--space-3)', maxHeight: '28rem' }}
                  >
                    {rawReport.content}
                  </pre>
                ) : null}
              </div>

              {report.exclusions.length > 0 ? (
                <div style={{ marginTop: 'var(--space-4)' }}>
                  <h3 className="bm-panel-title">
                    排除项（{report.exclusions.length}，每条都有 reason）
                  </h3>
                  <div className="bm-table-wrap">
                    <table className="bm-table">
                      <thead>
                        <tr>
                          <th scope="col">路径</th>
                          <th scope="col">理由</th>
                          <th scope="col">来源</th>
                        </tr>
                      </thead>
                      <tbody>
                        {report.exclusions.map((exclusion, index) => (
                          <tr key={`${index}-${exclusion.path}`}>
                            <td>
                              <code>{exclusion.path}</code>
                            </td>
                            <td>{exclusion.reason}</td>
                            <td>{exclusion.source === 'builtin' ? '内置默认' : '配置'}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              ) : null}

              {report.mode === 'whitelist' ? (
                <div style={{ marginTop: 'var(--space-4)' }}>
                  <h3 className="bm-panel-title">
                    未扫描路径（白名单模式，共 {report.unscannedTotal}）
                  </h3>
                  {report.unscannedPaths.length === 0 ? (
                    <p className="bm-field-hint">白名单已覆盖全部文件。</p>
                  ) : (
                    <ul className="bm-steps">
                      {report.unscannedPaths.slice(0, 200).map((path) => (
                        <li key={path}>
                          <code>{path}</code>
                        </li>
                      ))}
                    </ul>
                  )}
                  {report.unscannedPaths.length > 200 ? (
                    <p className="bm-field-hint">
                      其余 {report.unscannedPaths.length - 200} 个路径见 JSON 报告。
                    </p>
                  ) : null}
                </div>
              ) : null}

              {report.skipped.length > 0 ? (
                <details style={{ marginTop: 'var(--space-4)' }}>
                  <summary className="bm-panel-title">跳过文件（{report.skipped.length}）</summary>
                  <ul className="bm-steps">
                    {report.skipped.map((item, index) => (
                      <li key={`${index}-${item.path}`}>
                        <code>{item.path}</code> · {item.reason} · {item.detail ?? ''}
                      </li>
                    ))}
                  </ul>
                </details>
              ) : null}
            </>
          )}
        </div>
      </section>

      <section className="bm-section" aria-labelledby="bm-scan-rules-title">
        <div className="bm-section-head">
          <div>
            <h2 className="bm-section-title" id="bm-scan-rules-title">
              规则包 v1
            </h2>
            <p className="bm-section-note">
              内置规则与自定义规则均在本地匹配；默认高熵阈值为 4.0 bits/char（hex
              按字母表上限调整）。
            </p>
          </div>
        </div>
        <div className="bm-panel">
          {rules.length === 0 ? (
            <p className="bm-field-hint">bmd 不可用或尚未加载规则列表。</p>
          ) : (
            <details>
              <summary className="bm-panel-title">内置规则（{rules.length}）</summary>
              <ul className="bm-steps">
                {rules.map((rule) => (
                  <li key={rule.id}>
                    <code>{rule.id}</code> · {rule.name} · {rule.category} · {rule.level}
                  </li>
                ))}
              </ul>
            </details>
          )}
          <p className="bm-field-hint" style={{ marginTop: 'var(--space-3)' }}>
            规则包版本：{moduleStatus?.status?.rulesVersion ?? 'v1'} · 配置中的自定义规则：
            {customRulesCount} 条
          </p>
        </div>
      </section>
    </div>
  );
}

export const scanFeature: StudioFeatureDefinition = {
  id: 'scan',
  title: '脱敏扫描',
  summary:
    '规则包 v1、熵检测、git 历史流式扫描、L0–L4 分级与 JSON/MD/SARIF 报告，默认不联网且报告脱敏。',
  milestone: 'M6',
  dependencies: ['规则包 v1', '本机 bmd'],
  Component: ScanFeaturePage,
};
