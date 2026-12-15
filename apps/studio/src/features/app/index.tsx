import { useCallback, useEffect, useMemo, useState, type FormEvent } from 'react';
import {
  evaluateAppLaunch,
  validateAppPolicy,
  type AppHumanLaunchPolicy,
  type AppMatchBy,
  type AppPolicyConfig,
  type AppRuleConfig,
} from '@boundary-manager/app';
import {
  StudioApiError,
  configWithAppEnabled,
  getAppEvents,
  getAppInventory,
  getAppStatus,
  saveConfig,
  type AppDaemonStatusEnvelope,
  type AppEventsEnvelope,
  type AppInventoryEnvelope,
} from '../../shared/api';
import { Icon, InlineError, StatusBadge } from '../../shared/ui';
import type { StudioFeatureDefinition, StudioFeatureProps } from '../../shared/studio-feature';
import type { BoundaryConfig } from '../../shared/types';

type ConfigWithApp = BoundaryConfig & { readonly app?: AppPolicyConfig };

const MATCH_OPTIONS: readonly { readonly value: AppMatchBy; readonly label: string }[] = [
  { value: 'exe', label: '可执行文件名（exe，忽略大小写与 .exe）' },
  { value: 'name', label: '产品 / 显示名（name）' },
  { value: 'signer', label: '签名者（signer；工具参数级不可判定，仅后台进程）' },
  { value: 'hash', label: '文件 SHA256（hash；工具参数级不可判定，仅后台进程）' },
];

const HUMAN_OPTIONS: readonly { readonly value: AppHumanLaunchPolicy; readonly label: string }[] = [
  { value: 'allow', label: '放行人类自行启动（默认，不误杀）' },
  { value: 'block', label: '人类启动也拦截（更严格）' },
];

function readApp(config: BoundaryConfig): AppPolicyConfig {
  const value = (config as ConfigWithApp).app;
  return value !== undefined && typeof value === 'object' && value !== null ? value : {};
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

function makeRuleId(): string {
  return `app-rule-${Date.now().toString(36)}-${Math.floor(Math.random() * 0x10000).toString(36)}`;
}

function matchByLabel(matchBy: string | undefined): string {
  if (matchBy === 'name') return '显示名 name';
  if (matchBy === 'signer') return '签名者 signer';
  if (matchBy === 'hash') return '哈希 hash';
  return '可执行文件名 exe';
}

function formatTime(value: string | undefined): string {
  if (value === undefined) return '—';
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return value;
  return date.toLocaleString('zh-CN', { hour12: false });
}

function basename(value: string): string {
  const parts = value.replace(/\\/g, '/').split('/');
  return parts[parts.length - 1] ?? value;
}

export function AppFeaturePage({ config, onConfigChange }: StudioFeatureProps) {
  const app = useMemo(() => readApp(config), [config]);
  const rules = useMemo<readonly AppRuleConfig[]>(() => app.rules ?? [], [app]);
  const appEnabled = config.features?.app === true;

  const [busy, setBusy] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const [matchBy, setMatchBy] = useState<AppMatchBy>('exe');
  const [value, setValue] = useState('');
  const [blockLaunch, setBlockLaunch] = useState(true);
  const [blockBackground, setBlockBackground] = useState(true);
  const [humanLaunch, setHumanLaunch] = useState<AppHumanLaunchPolicy>('allow');
  const [tags, setTags] = useState('');
  const [note, setNote] = useState('');
  const [editingId, setEditingId] = useState<string | null>(null);

  const [monitorEnabled, setMonitorEnabled] = useState(true);
  const [pollIntervalMs, setPollIntervalMs] = useState('2000');
  const [sessionWindowMs, setSessionWindowMs] = useState('15000');

  const [statusEnvelope, setStatusEnvelope] = useState<AppDaemonStatusEnvelope | null>(null);
  const [eventsEnvelope, setEventsEnvelope] = useState<AppEventsEnvelope | null>(null);
  const [inventory, setInventory] = useState<AppInventoryEnvelope | null>(null);
  const [inventoryBusy, setInventoryBusy] = useState(false);

  const [trialTarget, setTrialTarget] = useState('');
  const [trialKind, setTrialKind] = useState<'launch' | 'attach'>('launch');
  const [trialResult, setTrialResult] = useState<ReturnType<typeof evaluateAppLaunch> | null>(null);
  const [trialError, setTrialError] = useState<string | null>(null);

  useEffect(() => {
    const current = readApp(config);
    setMonitorEnabled(current.monitor !== false);
    setPollIntervalMs(String(current.pollIntervalMs ?? 2000));
    setSessionWindowMs(String(current.sessionWindowMs ?? 15000));
  }, [config]);

  const refreshDaemon = useCallback(async () => {
    try {
      const [status, events] = await Promise.all([getAppStatus(), getAppEvents(20)]);
      setStatusEnvelope(status);
      setEventsEnvelope(events);
    } catch (caught) {
      setStatusEnvelope({ available: false, reason: messageOf(caught) });
      setEventsEnvelope({ available: false, events: [], total: 0, reason: messageOf(caught) });
    }
  }, []);

  useEffect(() => {
    void refreshDaemon();
  }, [refreshDaemon]);

  const persistApp = async (
    nextApp: AppPolicyConfig,
    successMessage: string,
    busyKey = 'save',
  ): Promise<boolean> => {
    setBusy(busyKey);
    setError(null);
    setMessage(null);
    try {
      const issues = validateAppPolicy(nextApp);
      if (issues.length > 0) {
        setError(issues.map((issue) => `${issue.path} ${issue.message}`).join('；'));
        return false;
      }
      const nextConfig = configWithAppEnabled(config, nextApp);
      const response = await saveConfig(nextConfig);
      onConfigChange(response.config);
      const sync = response.appSync;
      if (sync !== undefined && (sync.status === 'failed' || sync.status === 'unavailable')) {
        setMessage(successMessage);
        setError(sync.message);
        return true;
      }
      setMessage(sync?.status === 'synced' ? `${successMessage}${sync.message}` : successMessage);
      await refreshDaemon();
      return true;
    } catch (caught) {
      setError(messageOf(caught));
      return false;
    } finally {
      setBusy(null);
    }
  };

  const resetForm = (): void => {
    setMatchBy('exe');
    setValue('');
    setBlockLaunch(true);
    setBlockBackground(true);
    setHumanLaunch('allow');
    setTags('');
    setNote('');
    setEditingId(null);
  };

  const startEdit = (rule: AppRuleConfig): void => {
    setEditingId(rule.id ?? null);
    setMatchBy(rule.matchBy ?? 'exe');
    setValue(rule.value);
    setBlockLaunch(rule.blockLaunch !== false);
    setBlockBackground(rule.blockBackground !== false);
    setHumanLaunch(rule.humanLaunch ?? 'allow');
    setTags((rule.tags ?? []).join(', '));
    setNote(rule.note ?? '');
    setError(null);
    setMessage(null);
  };

  const submitRule = async (event: FormEvent): Promise<void> => {
    event.preventDefault();
    if (busy !== null) return;
    const trimmed = value.trim();
    if (trimmed === '') {
      setError('请输入匹配值（value）。');
      return;
    }
    const parsedTags = tags
      .split(',')
      .map((item) => item.trim())
      .filter((item) => item !== '');
    const trimmedNote = note.trim();
    const nextRule: AppRuleConfig = {
      id: editingId ?? makeRuleId(),
      matchBy,
      value: trimmed,
      blockLaunch,
      blockBackground,
      humanLaunch,
      tags: parsedTags,
      ...(trimmedNote === '' ? {} : { note: trimmedNote }),
      enabled: true,
    };
    const nextRules =
      editingId === null
        ? [...rules, nextRule]
        : rules.map((rule) =>
            rule.id === editingId
              ? { ...rule, ...nextRule, enabled: rule.enabled !== false }
              : rule,
          );
    const saved = await persistApp(
      { ...app, rules: nextRules },
      editingId === null ? '禁用规则已新增。' : '禁用规则已更新。',
      'rule',
    );
    if (saved) resetForm();
  };

  const toggleRule = async (rule: AppRuleConfig, enabled: boolean): Promise<void> => {
    if (busy !== null || rule.id === undefined) return;
    const nextRules = rules.map((item) => (item.id === rule.id ? { ...item, enabled } : item));
    await persistApp(
      { ...app, rules: nextRules },
      enabled ? '规则已启用。' : '规则已停用。',
      'rule',
    );
  };

  const deleteRule = async (rule: AppRuleConfig): Promise<void> => {
    if (busy !== null || rule.id === undefined) return;
    const nextRules = rules.filter((item) => item.id !== rule.id);
    const saved = await persistApp({ ...app, rules: nextRules }, '规则已删除。', 'rule');
    if (saved && editingId === rule.id) resetForm();
  };

  const saveMonitorSettings = async (): Promise<void> => {
    if (busy !== null) return;
    const poll = Number(pollIntervalMs);
    if (!Number.isInteger(poll) || poll < 50 || poll > 600000) {
      setError('采样间隔必须是 50–600000 的整数（毫秒）。');
      return;
    }
    const windowMs = Number(sessionWindowMs);
    if (!Number.isInteger(windowMs) || windowMs < 0 || windowMs > 3600000) {
      setError('AI 会话窗口必须是 0–3600000 的整数（毫秒；0 表示只按父进程链归因）。');
      return;
    }
    await persistApp(
      {
        ...app,
        monitor: monitorEnabled,
        pollIntervalMs: poll,
        sessionWindowMs: windowMs,
      },
      '采样设置已保存。',
      'settings',
    );
  };

  const loadInventory = async (): Promise<void> => {
    if (inventoryBusy) return;
    setInventoryBusy(true);
    setError(null);
    try {
      setInventory(await getAppInventory());
    } catch (caught) {
      setError(messageOf(caught));
    } finally {
      setInventoryBusy(false);
    }
  };

  const addFromInventory = async (name: string, exe: string | undefined): Promise<void> => {
    if (busy !== null) return;
    const rule: AppRuleConfig =
      exe === undefined
        ? { id: makeRuleId(), matchBy: 'name', value: name, enabled: true }
        : { id: makeRuleId(), matchBy: 'exe', value: basename(exe), enabled: true };
    const saved = await persistApp(
      { ...app, rules: [...rules, rule] },
      '已按软件清单加入禁用规则。',
      'rule',
    );
    if (saved) resetForm();
  };

  const runTrial = (event: FormEvent): void => {
    event.preventDefault();
    setTrialError(null);
    try {
      setTrialResult(
        evaluateAppLaunch(app, trialTarget, trialKind === 'launch' ? 'app.launch' : 'app.attach'),
      );
    } catch (caught) {
      setTrialResult(null);
      setTrialError(messageOf(caught));
    }
  };

  const status = statusEnvelope?.available === true ? statusEnvelope.status : undefined;
  const events = eventsEnvelope?.events ?? [];

  return (
    <div>
      <header className="bm-page-head">
        <div>
          <h1 className="bm-page-title bm-page-title--compact">软件禁用</h1>
          <p className="bm-lede">
            对禁用软件做两层拦截：AI 通过 <code>computer_apps launch</code>{' '}
            等工具显式启动时按参数拒绝； 后台由 bmd 每 2 秒采样进程表，发现 AI 会话窗口内或 AI
            进程树下的禁用软件新进程时终止并写高危审计。
            人类自行启动默认放行、不告警（可在规则里显式改为同样拦截）。
          </p>
        </div>
        <div className="bm-hero-card">
          <StatusBadge tone={appEnabled ? 'ok' : 'neutral'}>
            {appEnabled ? '软件禁用已启用' : '软件禁用未启用'}
          </StatusBadge>
          <span className="bm-hero-number" style={{ marginTop: 'var(--space-4)' }}>
            {rules.length}
          </span>
          <p className="bm-hero-label">
            条软件禁用规则（后台拦截 {rules.filter((rule) => rule.blockBackground !== false).length}{' '}
            条）
          </p>
          <div className="bm-hero-split">
            <div className="bm-mini-stat">
              <strong>
                {status === undefined ? '—' : status.monitor.running ? '运行中' : '未运行'}
              </strong>
              <span>bmd 进程采样</span>
            </div>
            <div className="bm-mini-stat">
              <strong>{status === undefined ? '—' : status.events}</strong>
              <span>采样命中事件</span>
            </div>
          </div>
        </div>
      </header>

      {!appEnabled ? (
        <div className="bm-alert bm-alert--warn">
          <Icon name="alert" size={18} />
          <p>
            <strong>软件禁用尚未启用</strong>
            当前 features.app=false：生成的策略快照不含 app 规则，bmd
            也不会启动进程采样。添加规则或保存设置会自动启用 features.app。
          </p>
        </div>
      ) : null}
      {statusEnvelope !== null && !statusEnvelope.available ? (
        <div className="bm-alert bm-alert--warn" style={{ marginTop: 'var(--space-3)' }}>
          <Icon name="clock" size={18} />
          <p>
            <strong>bmd 不可用</strong>
            {statusEnvelope.reason ?? '守护进程未运行'}
            。工具参数级拦截仍由生成的插件按快照执行；后台进程采样与终止需要 bmd 运行。
          </p>
        </div>
      ) : null}
      {status !== undefined && status.monitor.sampler === 'unsupported' ? (
        <div className="bm-alert bm-alert--warn" style={{ marginTop: 'var(--space-3)' }}>
          <Icon name="clock" size={18} />
          <p>
            <strong>进程采样降级</strong>
            当前平台没有 v1 进程采样器（只承诺 Windows）；工具参数级拦截仍可用。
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

      <section className="bm-section" aria-labelledby="bm-app-rules-title">
        <div className="bm-section-head">
          <div>
            <h2 className="bm-section-title" id="bm-app-rules-title">
              禁用规则
            </h2>
            <p className="bm-section-note">
              匹配维度：exe（可执行文件名，忽略大小写与
              .exe）、name（显示/产品名）、signer（签名者，仅后台）、hash（SHA256，仅后台）。
              工具参数级（blockLaunch）只判定 exe / name；signer / hash 由 bmd
              在进程采样时按需解析。
            </p>
          </div>
        </div>

        <div className="bm-panel">
          <div className="bm-panel-head">
            <div>
              <h2 className="bm-panel-title">{editingId === null ? '新增规则' : '编辑规则'}</h2>
              <p className="bm-panel-sub">
                保存后自动启用 features.app，并 best-effort 同步 app 段到运行中的 bmd。
              </p>
            </div>
          </div>
          <form onSubmit={(event) => void submitRule(event)} aria-label="软件禁用规则表单">
            <div className="bm-form-grid">
              <div className="bm-field">
                <label htmlFor="bm-app-match-by">匹配维度</label>
                <select
                  id="bm-app-match-by"
                  className="bm-select"
                  value={matchBy}
                  disabled={busy !== null}
                  onChange={(event) => setMatchBy(event.target.value as AppMatchBy)}
                >
                  {MATCH_OPTIONS.map((option) => (
                    <option key={option.value} value={option.value}>
                      {option.label}
                    </option>
                  ))}
                </select>
              </div>
              <div className="bm-field bm-field--full">
                <label htmlFor="bm-app-value">匹配值（value）</label>
                <input
                  id="bm-app-value"
                  className="bm-input"
                  value={value}
                  placeholder="例如 notepad.exe、Google Chrome、CN=Acme 或 64 位 SHA256"
                  autoComplete="off"
                  spellCheck={false}
                  disabled={busy !== null}
                  aria-invalid={value.trim() === ''}
                  onChange={(event) => setValue(event.target.value)}
                />
              </div>
              <div className="bm-field">
                <label htmlFor="bm-app-human">人类自行启动</label>
                <select
                  id="bm-app-human"
                  className="bm-select"
                  value={humanLaunch}
                  disabled={busy !== null}
                  onChange={(event) => setHumanLaunch(event.target.value as AppHumanLaunchPolicy)}
                >
                  {HUMAN_OPTIONS.map((option) => (
                    <option key={option.value} value={option.value}>
                      {option.label}
                    </option>
                  ))}
                </select>
              </div>
              <div className="bm-field">
                <label htmlFor="bm-app-note">备注（可选）</label>
                <input
                  id="bm-app-note"
                  className="bm-input"
                  value={note}
                  placeholder="这条规则的用途"
                  disabled={busy !== null}
                  onChange={(event) => setNote(event.target.value)}
                />
              </div>
              <div className="bm-field">
                <label htmlFor="bm-app-tags">标签（逗号分隔，可选）</label>
                <input
                  id="bm-app-tags"
                  className="bm-input"
                  value={tags}
                  placeholder="例如 娱乐, 客户数据"
                  disabled={busy !== null}
                  onChange={(event) => setTags(event.target.value)}
                />
              </div>
              <div className="bm-field bm-field--full">
                <div className="bm-inline-form" style={{ marginTop: 0 }}>
                  <label className="bm-checkbox">
                    <input
                      type="checkbox"
                      checked={blockLaunch}
                      disabled={busy !== null}
                      onChange={(event) => setBlockLaunch(event.target.checked)}
                    />
                    拦截 AI 工具显式启动（blockLaunch）
                  </label>
                  <label className="bm-checkbox">
                    <input
                      type="checkbox"
                      checked={blockBackground}
                      disabled={busy !== null}
                      onChange={(event) => setBlockBackground(event.target.checked)}
                    />
                    拦截后台新进程（blockBackground，由 bmd 终止）
                  </label>
                </div>
              </div>
            </div>
            <div
              className="bm-inline-form"
              style={{ marginTop: 'var(--space-3)', alignItems: 'center' }}
            >
              <button
                type="submit"
                className="bm-button bm-button--primary"
                disabled={busy !== null}
              >
                {busy === 'rule' ? '保存中…' : editingId === null ? '加入禁用表' : '保存修改'}
              </button>
              {editingId !== null ? (
                <button
                  type="button"
                  className="bm-button bm-button--ghost"
                  disabled={busy !== null}
                  onClick={resetForm}
                >
                  取消编辑
                </button>
              ) : null}
            </div>
          </form>
        </div>

        <div className="bm-panel" style={{ marginTop: 'var(--space-4)' }}>
          <div className="bm-panel-head">
            <div>
              <h2 className="bm-panel-title">当前规则（{rules.length}）</h2>
              <p className="bm-panel-sub">
                启停、删除都会校验后保存配置；规则同时进入策略快照（工具参数级）与 bmd
                配置（后台采样）。
              </p>
            </div>
          </div>
          {rules.length === 0 ? (
            <div className="bm-empty">还没有禁用规则。添加第一条规则后，保存会自动启用功能。</div>
          ) : (
            <ul className="bm-rule-list">
              {rules.map((rule, index) => (
                <li className="bm-rule-item" key={rule.id ?? `${rule.value}-${index}`}>
                  <div className="bm-rule-main">
                    <p className="bm-rule-path">{rule.value}</p>
                    <p className="bm-rule-meta">
                      {rule.id ?? '（无 id）'} · {matchByLabel(rule.matchBy)} ·{' '}
                      {rule.blockLaunch === false ? '不拦截启动' : '拦截启动'} ·{' '}
                      {rule.blockBackground === false ? '不拦截后台' : '拦截后台'} ·{' '}
                      {rule.humanLaunch === 'block' ? '人类启动也拦截' : '人类启动放行'}
                      {rule.enabled === false ? ' · 已停用' : ''}
                      {rule.tags !== undefined && rule.tags.length > 0
                        ? ` · 标签：${rule.tags.join(', ')}`
                        : ''}
                      {rule.note === undefined ? '' : ` · ${rule.note}`}
                    </p>
                  </div>
                  <div
                    className="bm-inline-form"
                    style={{ marginTop: 0, gap: 'var(--space-2)', alignItems: 'center' }}
                  >
                    <label className="bm-checkbox" title="启用 / 停用">
                      <input
                        type="checkbox"
                        checked={rule.enabled !== false}
                        disabled={busy !== null || rule.id === undefined}
                        aria-label={`启用规则 ${rule.value}`}
                        onChange={(event) => void toggleRule(rule, event.target.checked)}
                      />
                      启用
                    </label>
                    <button
                      type="button"
                      className="bm-button bm-button--ghost bm-button--small"
                      disabled={busy !== null}
                      onClick={() => startEdit(rule)}
                    >
                      编辑
                    </button>
                    <button
                      type="button"
                      className="bm-button bm-button--ghost bm-button--small"
                      title={`删除 ${rule.value}`}
                      aria-label={`删除规则 ${rule.value}`}
                      disabled={busy !== null || rule.id === undefined}
                      onClick={() => void deleteRule(rule)}
                    >
                      <Icon name="trash" size={15} />
                    </button>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </div>
      </section>

      <section className="bm-section" aria-labelledby="bm-app-monitor-title">
        <div className="bm-section-head">
          <div>
            <h2 className="bm-section-title" id="bm-app-monitor-title">
              进程采样与中断
            </h2>
            <p className="bm-section-note">
              bmd 每 pollIntervalMs 采样一次进程表（Windows：持久 PowerShell +
              NtQuerySystemInformation，不依赖 wmic）。 新增进程命中 blockBackground 规则且位于 AI
              进程树下或 AI 会话窗口内 → 终止进程、向插件入队中断请求并写高危审计。 终止失败会标
              killFailed=true 并升级为高危，不谎报成功。
            </p>
          </div>
        </div>
        <div className="bm-panel">
          <div className="bm-form-grid">
            <div className="bm-field">
              <label className="bm-checkbox">
                <input
                  type="checkbox"
                  checked={monitorEnabled}
                  disabled={busy !== null}
                  onChange={(event) => setMonitorEnabled(event.target.checked)}
                />
                启用后台进程采样（monitor）
              </label>
              <p className="bm-field-hint">关闭后仍保留工具参数级拦截；后台采样不启动。</p>
            </div>
            <div className="bm-field">
              <label htmlFor="bm-app-poll">采样间隔（毫秒，50–600000）</label>
              <input
                id="bm-app-poll"
                className="bm-input"
                type="number"
                min={50}
                max={600000}
                step={100}
                value={pollIntervalMs}
                disabled={busy !== null}
                onChange={(event) => setPollIntervalMs(event.target.value)}
              />
              <p className="bm-field-hint">
                默认 2000ms；采样与判定开销目标：单次 &lt; 80ms、CPU &lt; 1%。
              </p>
            </div>
            <div className="bm-field">
              <label htmlFor="bm-app-window">AI 会话窗口（毫秒，0–3600000）</label>
              <input
                id="bm-app-window"
                className="bm-input"
                type="number"
                min={0}
                max={3600000}
                step={1000}
                value={sessionWindowMs}
                disabled={busy !== null}
                onChange={(event) => setSessionWindowMs(event.target.value)}
              />
              <p className="bm-field-hint">
                窗口内出现的新进程归因于 AI 并终止；窗口外且不在 AI 进程树下的人类启动不误杀。0
                表示只按父进程链归因。
              </p>
            </div>
          </div>
          <div className="bm-inline-form" style={{ marginTop: 'var(--space-3)' }}>
            <button
              type="button"
              className="bm-button bm-button--primary"
              disabled={busy !== null}
              onClick={() => void saveMonitorSettings()}
            >
              {busy === 'settings' ? '保存中…' : '保存采样设置'}
            </button>
            <button
              type="button"
              className="bm-button bm-button--ghost"
              disabled={busy !== null}
              onClick={() => void refreshDaemon()}
            >
              <Icon name="refresh" size={14} />
              刷新 bmd 状态
            </button>
          </div>
        </div>

        <div className="bm-panel" style={{ marginTop: 'var(--space-4)' }}>
          <div className="bm-panel-head">
            <div>
              <h2 className="bm-panel-title">bmd 软件禁用模块状态</h2>
              <p className="bm-panel-sub">来自 /v1/app/status；bmd 未运行时此处不可用。</p>
            </div>
          </div>
          {status === undefined ? (
            <div className="bm-empty">
              {statusEnvelope === null ? '正在读取…' : (statusEnvelope.reason ?? 'bmd 不可用')}
            </div>
          ) : (
            <dl className="bm-facts">
              <div className="bm-fact">
                <dt>采样器</dt>
                <dd>
                  {status.monitor.sampler} · {status.monitor.running ? '轮询运行中' : '未轮询'} ·{' '}
                  基线{status.monitor.baseline ? '已建立' : '未建立'} · 进程{' '}
                  {status.monitor.totalProcesses} 个
                </dd>
              </div>
              <div className="bm-fact">
                <dt>最近采样</dt>
                <dd>
                  {formatTime(status.monitor.lastSampleAt)} · 采样 {status.monitor.lastSampleMs}ms ·
                  分析 {status.monitor.lastAnalysisMs}ms · 估算 CPU{' '}
                  {status.monitor.cpuEstimatePercent ?? '—'}%
                </dd>
              </div>
              <div className="bm-fact">
                <dt>规则</dt>
                <dd>
                  {status.rules.total} 条（启用 {status.rules.enabled}；启动拦截{' '}
                  {status.rules.blockLaunch}； 后台拦截 {status.rules.blockBackground}）
                </dd>
              </div>
              <div className="bm-fact">
                <dt>AI 归因</dt>
                <dd>
                  已注册 agent 进程 {status.agents.length} 个 · 活跃会话{' '}
                  {status.activeSessions.length === 0 ? '无' : status.activeSessions.join(', ')} ·
                  人类启动已放行 {status.humanIgnored} 次
                </dd>
              </div>
              <div className="bm-fact">
                <dt>中断与事件</dt>
                <dd>
                  中断队列 {status.interrupts.pending} 条（latestSeq={status.interrupts.latestSeq}
                  ）· 命中事件 {status.events} 条
                  {status.monitor.lastError === undefined
                    ? ''
                    : ` · 最近采样错误：${status.monitor.lastError}`}
                </dd>
              </div>
              <div className="bm-fact">
                <dt>模块配置</dt>
                <dd>{status.configPath ?? '—'}</dd>
              </div>
            </dl>
          )}
        </div>

        <div className="bm-panel" style={{ marginTop: 'var(--space-4)' }}>
          <div className="bm-panel-head">
            <div>
              <h2 className="bm-panel-title">最近采样命中（{events.length}）</h2>
              <p className="bm-panel-sub">
                事件含 pid、exe、父进程链、命中规则与 killFailed；对应审计链中的高危 alert /
                interrupt 事件。
              </p>
            </div>
          </div>
          {events.length === 0 ? (
            <div className="bm-empty">
              {eventsEnvelope?.reason ??
                '还没有采样命中事件。被禁用的软件由 AI 在后台拉起时，这里会记录终止结果。'}
            </div>
          ) : (
            <div className="bm-table-wrap">
              <table className="bm-table">
                <thead>
                  <tr>
                    <th scope="col">时间</th>
                    <th scope="col">结果</th>
                    <th scope="col">进程</th>
                    <th scope="col">父进程链</th>
                    <th scope="col">规则 / 归因</th>
                  </tr>
                </thead>
                <tbody>
                  {events.map((event) => (
                    <tr key={event.id}>
                      <td>{formatTime(event.ts)}</td>
                      <td>
                        <StatusBadge tone={event.killFailed ? 'danger' : 'warn'}>
                          {event.killFailed ? 'killFailed' : event.type}
                        </StatusBadge>
                      </td>
                      <td>
                        {event.exe ?? event.name} · pid={event.pid}
                      </td>
                      <td>
                        {event.parentChain.length === 0
                          ? '—'
                          : event.parentChain
                              .map((entry) => `${entry.name}(${entry.pid})`)
                              .join(' <- ')}
                      </td>
                      <td>
                        {event.ruleId} · {event.origin}
                        {event.error === undefined ? '' : ` · ${event.error}`}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </section>

      <section className="bm-section" aria-labelledby="bm-app-inventory-title">
        <div className="bm-section-head">
          <div>
            <h2 className="bm-section-title" id="bm-app-inventory-title">
              软件清单
            </h2>
            <p className="bm-section-note">
              经 bmd 读取 Windows 注册表 Uninstall 键、Get-AppxPackage
              与常用安装目录。清单只读；点「加入禁用」会按 exe（或名称）添加规则。
            </p>
          </div>
        </div>
        <div className="bm-panel">
          <div className="bm-inline-form" style={{ marginTop: 0 }}>
            <button
              type="button"
              className="bm-button bm-button--primary"
              disabled={inventoryBusy}
              onClick={() => void loadInventory()}
            >
              {inventoryBusy ? '读取中…' : '加载软件清单'}
            </button>
            <StatusBadge tone={inventory?.available === true ? 'ok' : 'neutral'}>
              {inventory === null
                ? '尚未加载'
                : inventory.available
                  ? `${inventory.apps.length} 条 · ${inventory.durationMs.toFixed(0)}ms`
                  : '不可用'}
            </StatusBadge>
          </div>
          {inventory !== null && !inventory.available ? (
            <p className="bm-field-hint" style={{ marginTop: 'var(--space-3)' }}>
              {inventory.reason ?? 'bmd 不可用'}
            </p>
          ) : null}
          {inventory !== null && inventory.available && inventory.sources.length > 0 ? (
            <p className="bm-field-hint" style={{ marginTop: 'var(--space-3)' }}>
              {inventory.sources
                .map((source) =>
                  source.ok
                    ? `${source.source} ${source.count} 条`
                    : `${source.source} 失败：${source.error ?? '未知错误'}`,
                )
                .join(' · ')}
            </p>
          ) : null}
          {inventory !== null && inventory.apps.length > 0 ? (
            <div className="bm-table-wrap" style={{ marginTop: 'var(--space-3)' }}>
              <table className="bm-table">
                <thead>
                  <tr>
                    <th scope="col">名称</th>
                    <th scope="col">可执行文件</th>
                    <th scope="col">发布者 / 版本</th>
                    <th scope="col">来源</th>
                    <th scope="col">操作</th>
                  </tr>
                </thead>
                <tbody>
                  {inventory.apps.slice(0, 100).map((entry) => (
                    <tr key={entry.id}>
                      <td>{entry.name}</td>
                      <td>{entry.exe ?? '—'}</td>
                      <td>
                        {entry.publisher ?? '—'}
                        {entry.version === undefined ? '' : ` · ${entry.version}`}
                      </td>
                      <td>{entry.source}</td>
                      <td>
                        <button
                          type="button"
                          className="bm-button bm-button--ghost bm-button--small"
                          disabled={busy !== null}
                          title={`把 ${entry.name} 加入禁用规则`}
                          onClick={() => void addFromInventory(entry.name, entry.exe)}
                        >
                          加入禁用
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
              {inventory.apps.length > 100 ? (
                <p className="bm-field-hint" style={{ marginTop: 'var(--space-2)' }}>
                  仅显示前 100 条（共 {inventory.apps.length} 条）；完整清单可用 bm app list
                  --json。
                </p>
              ) : null}
            </div>
          ) : null}
        </div>
      </section>

      <section className="bm-section" aria-labelledby="bm-app-trial-title">
        <div className="bm-section-head">
          <div>
            <h2 className="bm-section-title" id="bm-app-trial-title">
              规则试算
            </h2>
            <p className="bm-section-note">
              在浏览器内按当前 app 配置离线判定一次启动 / 附着（不访问系统；signer / hash
              维度在试算中不命中）。
            </p>
          </div>
        </div>
        <div className="bm-panel">
          <form className="bm-inline-form" onSubmit={runTrial} aria-label="软件规则试算">
            <div className="bm-field" style={{ flex: 1, minWidth: 220 }}>
              <label htmlFor="bm-app-trial-target">待判定目标（应用名或可执行文件名）</label>
              <input
                id="bm-app-trial-target"
                className="bm-input"
                value={trialTarget}
                placeholder="例如 notepad.exe 或 Google Chrome"
                autoComplete="off"
                spellCheck={false}
                onChange={(event) => setTrialTarget(event.target.value)}
              />
            </div>
            <div className="bm-field" style={{ minWidth: 150 }}>
              <label htmlFor="bm-app-trial-kind">动作</label>
              <select
                id="bm-app-trial-kind"
                className="bm-select"
                value={trialKind}
                onChange={(event) => setTrialKind(event.target.value as 'launch' | 'attach')}
              >
                <option value="launch">启动 app.launch</option>
                <option value="attach">附着 app.attach</option>
              </select>
            </div>
            <button type="submit" className="bm-button bm-button--primary">
              试算
            </button>
          </form>
          {trialError !== null ? (
            <div style={{ marginTop: 'var(--space-3)' }}>
              <InlineError>{trialError}</InlineError>
            </div>
          ) : null}
          {trialResult !== null ? (
            <div className="bm-alert" role="status" style={{ marginTop: 'var(--space-3)' }}>
              <Icon name={trialResult.status === 'deny' ? 'alert' : 'check'} size={16} />
              <div>
                <p>
                  <strong>{trialResult.status === 'deny' ? 'DENY' : 'ALLOW'}</strong>{' '}
                  {trialResult.kind} {trialResult.target}
                </p>
                <p>
                  {trialResult.reason ??
                    (trialResult.ruleId === undefined
                      ? '未命中任何禁用规则'
                      : `命中规则 ${trialResult.ruleId}`)}
                </p>
              </div>
            </div>
          ) : null}
          <p className="bm-field-hint" style={{ marginTop: 'var(--space-3)' }}>
            CLI 对应命令：bm app list / bm app rules / bm app add / bm app check / bm app events /
            bm app kill / bm app sample / bm app status / bm app sync。
          </p>
        </div>
      </section>
    </div>
  );
}

export const appFeature: StudioFeatureDefinition = {
  id: 'app',
  title: '软件禁用',
  summary: '禁用软件清单、进程采样与终止、中断联动；人类自行启动不误杀。',
  milestone: 'M4',
  dependencies: ['策略快照', '本机 bmd'],
  Component: AppFeaturePage,
};
