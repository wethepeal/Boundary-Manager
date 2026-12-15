import { useEffect, useMemo, useState, type FormEvent } from 'react';
import {
  browserDegradation,
  evaluateNetUrl,
  validateNetPolicy,
  type NetPolicyConfig,
  type NetUrlEvaluation,
  type UrlRuleConfig,
  type UrlRuleKind,
  type UrlRuleMode,
} from '@boundary-manager/net';
import { StudioApiError, configWithNetEnabled, getEnvironment, saveConfig } from '../../shared/api';
import { Icon, InlineError, StatusBadge } from '../../shared/ui';
import type { StudioFeatureDefinition, StudioFeatureProps } from '../../shared/studio-feature';
import type { BoundaryConfig } from '../../shared/types';

type ConfigWithNet = BoundaryConfig & { readonly net?: NetPolicyConfig };

const KIND_OPTIONS: readonly { readonly value: UrlRuleKind; readonly label: string }[] = [
  { value: 'host', label: '域名（host，支持 *.example.com 与子域）' },
  { value: 'path', label: '路径（path，example.com/admin/* 支持 * 与 **）' },
  { value: 'regex', label: '正则（regex，对规范化后的 URL 匹配）' },
];

const MODE_OPTIONS: readonly { readonly value: UrlRuleMode; readonly label: string }[] = [
  { value: 'black', label: '黑名单（命中阻断）' },
  { value: 'white', label: '白名单（命中放行）' },
];

function readNet(config: BoundaryConfig): NetPolicyConfig {
  const value = (config as ConfigWithNet).net;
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
  return `net-rule-${Date.now().toString(36)}-${Math.floor(Math.random() * 0x10000).toString(36)}`;
}

function kindLabel(kind: UrlRuleKind | undefined): string {
  if (kind === 'path') return '路径 path';
  if (kind === 'regex') return '正则 regex';
  return '域名 host';
}

function modeLabel(mode: UrlRuleMode | undefined): string {
  return mode === 'white' ? '白名单（放行）' : '黑名单（阻断）';
}

export function NetFeaturePage({ config, onConfigChange }: StudioFeatureProps) {
  const net = useMemo(() => readNet(config), [config]);
  const rules = useMemo<readonly UrlRuleConfig[]>(() => net.rules ?? [], [net]);
  const blackCount = rules.filter((rule) => (rule.mode ?? 'black') === 'black').length;
  const whiteCount = rules.filter((rule) => rule.mode === 'white').length;

  const [daemonRunning, setDaemonRunning] = useState<boolean | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const [pattern, setPattern] = useState('');
  const [kind, setKind] = useState<UrlRuleKind>('host');
  const [mode, setMode] = useState<UrlRuleMode>('black');
  const [tags, setTags] = useState('');
  const [note, setNote] = useState('');
  const [editingId, setEditingId] = useState<string | null>(null);

  const [listMode, setListMode] = useState<'blacklist' | 'whitelist'>('blacklist');
  const [paymentSensitivity, setPaymentSensitivity] = useState(50);
  const [exfilSensitivity, setExfilSensitivity] = useState(50);
  const [maxBodyKb, setMaxBodyKb] = useState('64');
  const [browserMode, setBrowserMode] = useState<'args-only' | 'cdp'>('args-only');
  const [cdpPort, setCdpPort] = useState('9222');

  const [trialUrl, setTrialUrl] = useState('');
  const [trial, setTrial] = useState<NetUrlEvaluation | null>(null);
  const [trialError, setTrialError] = useState<string | null>(null);

  useEffect(() => {
    const current = readNet(config);
    setListMode(current.mode ?? 'blacklist');
    setPaymentSensitivity(current.payment?.sensitivity ?? 50);
    setExfilSensitivity(current.exfil?.sensitivity ?? 50);
    setMaxBodyKb(String(Math.round((current.exfil?.maxUnknownBodyBytes ?? 65536) / 1024)));
    setBrowserMode(current.browser?.mode ?? 'args-only');
    setCdpPort(String(current.browser?.cdpPort ?? 9222));
  }, [config]);

  useEffect(() => {
    let cancelled = false;
    void getEnvironment()
      .then((environment) => {
        if (!cancelled) setDaemonRunning(environment.daemon.running);
      })
      .catch(() => {
        if (!cancelled) setDaemonRunning(false);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const degradation = useMemo(() => browserDegradation(net.browser), [net]);

  const persistNet = async (
    nextNet: NetPolicyConfig,
    successMessage: string,
    busyKey = 'save',
  ): Promise<boolean> => {
    setBusy(busyKey);
    setError(null);
    setMessage(null);
    try {
      const issues = validateNetPolicy(nextNet);
      if (issues.length > 0) {
        setError(issues.map((issue) => `${issue.path} ${issue.message}`).join('；'));
        return false;
      }
      const nextConfig: BoundaryConfig = configWithNetEnabled(config, nextNet);
      const response = await saveConfig(nextConfig);
      onConfigChange(response.config);
      const sync = response.netSync;
      if (sync !== undefined && (sync.status === 'failed' || sync.status === 'unavailable')) {
        setMessage(successMessage);
        setError(sync.message);
        return true;
      }
      setMessage(sync?.status === 'synced' ? `${successMessage}${sync.message}` : successMessage);
      return true;
    } catch (caught) {
      setError(messageOf(caught));
      return false;
    } finally {
      setBusy(null);
    }
  };

  const resetForm = (): void => {
    setPattern('');
    setKind('host');
    setMode('black');
    setTags('');
    setNote('');
    setEditingId(null);
  };

  const startEdit = (rule: UrlRuleConfig): void => {
    setEditingId(rule.id ?? null);
    setPattern(rule.pattern);
    setKind(rule.kind ?? 'host');
    setMode(rule.mode ?? 'black');
    setTags((rule.tags ?? []).join(', '));
    setNote(rule.note ?? '');
    setError(null);
    setMessage(null);
  };

  const submitRule = async (event: FormEvent): Promise<void> => {
    event.preventDefault();
    if (busy !== null) return;
    const trimmed = pattern.trim();
    if (trimmed === '') {
      setError('请输入规则模式（pattern）。');
      return;
    }
    const parsedTags = tags
      .split(',')
      .map((item) => item.trim())
      .filter((item) => item !== '');
    const trimmedNote = note.trim();
    const nextRule: UrlRuleConfig = {
      id: editingId ?? makeRuleId(),
      pattern: trimmed,
      kind,
      mode,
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
    const saved = await persistNet(
      { ...net, rules: nextRules },
      editingId === null ? '规则已新增。' : '规则已更新。',
      'rule',
    );
    if (saved) resetForm();
  };

  const toggleRule = async (rule: UrlRuleConfig, enabled: boolean): Promise<void> => {
    if (busy !== null || rule.id === undefined) return;
    const nextRules = rules.map((item) => (item.id === rule.id ? { ...item, enabled } : item));
    await persistNet(
      { ...net, rules: nextRules },
      enabled ? '规则已启用。' : '规则已禁用。',
      'rule',
    );
  };

  const deleteRule = async (rule: UrlRuleConfig): Promise<void> => {
    if (busy !== null || rule.id === undefined) return;
    const nextRules = rules.filter((item) => item.id !== rule.id);
    const saved = await persistNet({ ...net, rules: nextRules }, '规则已删除。', 'rule');
    if (saved && editingId === rule.id) resetForm();
  };

  const changeListMode = async (nextMode: 'blacklist' | 'whitelist'): Promise<void> => {
    if (busy !== null) return;
    setListMode(nextMode);
    const saved = await persistNet(
      { ...net, mode: nextMode },
      nextMode === 'whitelist'
        ? '已切换为白名单模式：未命中域名的请求会被拒绝。'
        : '已切换为黑名单模式：仅命中黑名单的请求会被阻断。',
    );
    if (!saved) setListMode(net.mode ?? 'blacklist');
  };

  const saveSettings = async (): Promise<void> => {
    if (busy !== null) return;
    const kb = Number(maxBodyKb);
    if (!Number.isFinite(kb) || kb <= 0) {
      setError('异常外发体积阈值必须是正数（KB）。');
      return;
    }
    const port = Number(cdpPort);
    if (!Number.isInteger(port) || port < 1 || port > 65535) {
      setError('CDP 端口必须是 1–65535 的整数。');
      return;
    }
    const nextNet: NetPolicyConfig = {
      ...net,
      mode: listMode,
      payment: { ...(net.payment ?? {}), sensitivity: paymentSensitivity },
      exfil: {
        ...(net.exfil ?? {}),
        sensitivity: exfilSensitivity,
        maxUnknownBodyBytes: Math.max(1, Math.round(kb * 1024)),
      },
      browser: { ...(net.browser ?? {}), mode: browserMode, cdpPort: port },
    };
    await persistNet(nextNet, '检测设置已保存。');
  };

  const runTrial = (event: FormEvent): void => {
    event.preventDefault();
    setTrialError(null);
    try {
      setTrial(evaluateNetUrl(net, trialUrl));
    } catch (caught) {
      setTrial(null);
      setTrialError(messageOf(caught));
    }
  };

  return (
    <div>
      <header className="bm-page-head">
        <div>
          <h1 className="bm-page-title bm-page-title--compact">网络与浏览器</h1>
          <p className="bm-lede">
            用域名 / 路径 / 正则维护黑名单与白名单，并对支付表单与异常外发做检测。URL
            会先规范化（punycode、去 userinfo、默认端口、尾点、重定向链）再判定。
          </p>
        </div>
        <div className="bm-hero-card">
          <StatusBadge tone={degradation.degraded ? 'warn' : 'ok'}>{degradation.label}</StatusBadge>
          <span className="bm-hero-number" style={{ marginTop: 'var(--space-4)' }}>
            {rules.length}
          </span>
          <p className="bm-hero-label">
            条 URL 规则（黑名单 {blackCount} / 白名单 {whiteCount}）
          </p>
          <div className="bm-hero-split">
            <div className="bm-mini-stat">
              <strong>{listMode === 'whitelist' ? '白名单' : '黑名单'}</strong>
              <span>名单模式</span>
            </div>
            <div className="bm-mini-stat">
              <strong>{daemonRunning === null ? '—' : daemonRunning ? '运行中' : '未运行'}</strong>
              <span>bmd</span>
            </div>
          </div>
        </div>
      </header>

      <div className={`bm-alert${degradation.degraded ? ' bm-alert--warn' : ''}`}>
        <Icon name={degradation.degraded ? 'clock' : 'shield'} size={18} />
        <p>
          <strong>{degradation.degraded ? '浏览器深度监控降级' : '浏览器深度监控已启用'}</strong>
          {degradation.detail}
          {daemonRunning === false
            ? ' 当前 bmd 未运行：守护进程侧规则、CDP 连接与支付审批不可用。'
            : ''}
        </p>
      </div>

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

      <section className="bm-section" aria-labelledby="bm-net-list-title">
        <div className="bm-section-head">
          <div>
            <h2 className="bm-section-title" id="bm-net-list-title">
              URL 名单
            </h2>
            <p className="bm-section-note">
              黑名单命中阻断；白名单模式下未命中的域名一律阻断（按 label 边界匹配，不做
              evil.example.com.evil.net 这类后缀误放行）。更具体的规则优先：regex &gt; path &gt;
              host，同级冲突取更严格（黑名单优先）。
            </p>
          </div>
        </div>

        <div className="bm-panel">
          <div className="bm-panel-head">
            <div>
              <h2 className="bm-panel-title">名单模式</h2>
              <p className="bm-panel-sub">
                白名单模式是「默认拒绝」：只有白名单规则命中的 URL 才放行；黑名单规则仍会阻断。
              </p>
            </div>
          </div>
          <div className="bm-inline-form" role="radiogroup" aria-label="名单模式">
            <label className="bm-checkbox">
              <input
                type="radio"
                name="bm-net-list-mode"
                checked={listMode === 'blacklist'}
                disabled={busy !== null}
                onChange={() => void changeListMode('blacklist')}
              />
              黑名单模式（默认放行，命中黑名单阻断）
            </label>
            <label className="bm-checkbox">
              <input
                type="radio"
                name="bm-net-list-mode"
                checked={listMode === 'whitelist'}
                disabled={busy !== null}
                onChange={() => void changeListMode('whitelist')}
              />
              白名单模式（默认阻断，命中白名单放行）
            </label>
          </div>
        </div>

        <div className="bm-panel" style={{ marginTop: 'var(--space-4)' }}>
          <div className="bm-panel-head">
            <div>
              <h2 className="bm-panel-title">{editingId === null ? '新增规则' : '编辑规则'}</h2>
              <p className="bm-panel-sub">
                host 支持 *. 前缀与子域；path 支持 * / ** glob；regex 可用 i / m / s 标志。
              </p>
            </div>
          </div>
          <form onSubmit={(event) => void submitRule(event)} aria-label="URL 规则表单">
            <div className="bm-form-grid">
              <div className="bm-field bm-field--full">
                <label htmlFor="bm-net-rule-pattern">模式（pattern）</label>
                <input
                  id="bm-net-rule-pattern"
                  className="bm-input"
                  value={pattern}
                  placeholder="例如 evil.example、example.com/admin/* 或 ^https://.*\\.bad\\.example/"
                  autoComplete="off"
                  spellCheck={false}
                  disabled={busy !== null}
                  onChange={(event) => setPattern(event.target.value)}
                />
              </div>
              <div className="bm-field">
                <label htmlFor="bm-net-rule-kind">匹配方式</label>
                <select
                  id="bm-net-rule-kind"
                  className="bm-select"
                  value={kind}
                  disabled={busy !== null}
                  onChange={(event) => setKind(event.target.value as UrlRuleKind)}
                >
                  {KIND_OPTIONS.map((option) => (
                    <option key={option.value} value={option.value}>
                      {option.label}
                    </option>
                  ))}
                </select>
              </div>
              <div className="bm-field">
                <label htmlFor="bm-net-rule-mode">名单类型</label>
                <select
                  id="bm-net-rule-mode"
                  className="bm-select"
                  value={mode}
                  disabled={busy !== null}
                  onChange={(event) => setMode(event.target.value as UrlRuleMode)}
                >
                  {MODE_OPTIONS.map((option) => (
                    <option key={option.value} value={option.value}>
                      {option.label}
                    </option>
                  ))}
                </select>
              </div>
              <div className="bm-field">
                <label htmlFor="bm-net-rule-tags">标签（逗号分隔，可选）</label>
                <input
                  id="bm-net-rule-tags"
                  className="bm-input"
                  value={tags}
                  placeholder="例如 客户数据, 生产"
                  disabled={busy !== null}
                  onChange={(event) => setTags(event.target.value)}
                />
              </div>
              <div className="bm-field">
                <label htmlFor="bm-net-rule-note">备注（可选）</label>
                <input
                  id="bm-net-rule-note"
                  className="bm-input"
                  value={note}
                  placeholder="这条规则的用途"
                  disabled={busy !== null}
                  onChange={(event) => setNote(event.target.value)}
                />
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
                {busy === 'rule' ? '保存中…' : editingId === null ? '加入名单' : '保存修改'}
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
          <p className="bm-field-hint" style={{ marginTop: 'var(--space-3)' }}>
            规则保存在配置文件 net 段；保存时会自动启用 features.net 并 best-effort 同步到运行中的
            bmd。生成插件时 net 规则会并入策略快照，用于 web_fetch / web_search 等参数级通道；bmd
            未运行或同步失败时会在本页明确提示。
          </p>
        </div>

        <div className="bm-panel" style={{ marginTop: 'var(--space-4)' }}>
          <div className="bm-panel-head">
            <div>
              <h2 className="bm-panel-title">当前规则（{rules.length}）</h2>
              <p className="bm-panel-sub">禁用规则不会参与判定；删除与启停都会校验后保存。</p>
            </div>
          </div>
          {rules.length === 0 ? (
            <div className="bm-empty">还没有 URL 规则。黑名单模式下默认放行所有网络目标。</div>
          ) : (
            <ul className="bm-rule-list">
              {rules.map((rule, index) => (
                <li className="bm-rule-item" key={rule.id ?? `${rule.pattern}-${index}`}>
                  <div className="bm-rule-main">
                    <p className="bm-rule-path">{rule.pattern}</p>
                    <p className="bm-rule-meta">
                      {rule.id ?? '（无 id）'} · {modeLabel(rule.mode)} · {kindLabel(rule.kind)}
                      {rule.enabled === false ? ' · 已禁用' : ''}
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
                    <label className="bm-checkbox" title="启用 / 禁用">
                      <input
                        type="checkbox"
                        checked={rule.enabled !== false}
                        disabled={busy !== null || rule.id === undefined}
                        aria-label={`启用规则 ${rule.pattern}`}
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
                      title={`删除 ${rule.pattern}`}
                      aria-label={`删除规则 ${rule.pattern}`}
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

      <section className="bm-section" aria-labelledby="bm-net-detect-title">
        <div className="bm-section-head">
          <div>
            <h2 className="bm-section-title" id="bm-net-detect-title">
              支付与异常外发检测
            </h2>
            <p className="bm-section-note">
              支付表单命中时：CDP 已连接 → 触发 ask 审批；CDP 关闭或未连接 → 只记录告警（降级）。
              异常外发：未知域 + POST/PUT/PATCH + 体积超阈值 + 含金丝雀 / 密钥正则 → interrupt +
              高危告警。
            </p>
          </div>
        </div>
        <div className="bm-panel">
          <div className="bm-form-grid">
            <div className="bm-field">
              <label htmlFor="bm-net-payment-sensitivity">
                支付检测敏感度：{paymentSensitivity}
              </label>
              <input
                id="bm-net-payment-sensitivity"
                type="range"
                min={0}
                max={100}
                step={5}
                value={paymentSensitivity}
                disabled={busy !== null}
                style={{ width: '100%', accentColor: 'var(--color-accent)' }}
                onChange={(event) => setPaymentSensitivity(Number(event.target.value))}
              />
              <p className="bm-field-hint">
                越高越容易把页面判为支付场景（默认 50；阈值为 100 − 敏感度）。
              </p>
            </div>
            <div className="bm-field">
              <label htmlFor="bm-net-exfil-sensitivity">异常外发敏感度：{exfilSensitivity}</label>
              <input
                id="bm-net-exfil-sensitivity"
                type="range"
                min={0}
                max={100}
                step={5}
                value={exfilSensitivity}
                disabled={busy !== null}
                style={{ width: '100%', accentColor: 'var(--color-accent)' }}
                onChange={(event) => setExfilSensitivity(Number(event.target.value))}
              />
              <p className="bm-field-hint">
                越高体积阈值越低（默认 50：阈值 = 基准；100：基准的一半；0：基准的 1.5 倍）。
              </p>
            </div>
            <div className="bm-field">
              <label htmlFor="bm-net-exfil-max-kb">未知域出站体积阈值（KB）</label>
              <input
                id="bm-net-exfil-max-kb"
                className="bm-input"
                type="number"
                min={1}
                step={1}
                value={maxBodyKb}
                disabled={busy !== null}
                aria-invalid={!(Number(maxBodyKb) > 0)}
                onChange={(event) => setMaxBodyKb(event.target.value)}
              />
              <p className="bm-field-hint">缺省 64 KB；仅用于「未知域 + 内容信号」的组合判定。</p>
            </div>
            <div className="bm-field">
              <label htmlFor="bm-net-browser-mode">浏览器通道</label>
              <select
                id="bm-net-browser-mode"
                className="bm-select"
                value={browserMode}
                disabled={busy !== null}
                onChange={(event) => setBrowserMode(event.target.value as 'args-only' | 'cdp')}
              >
                <option value="args-only">仅参数级拦截（降级，默认）</option>
                <option value="cdp">CDP 深度监控（可选增强）</option>
              </select>
              <p className="bm-field-hint">
                选择 CDP 后，由 bmd 连接浏览器调试端口：bm net cdp connect --port {cdpPort}。
              </p>
            </div>
            <div className="bm-field">
              <label htmlFor="bm-net-cdp-port">CDP 端口</label>
              <input
                id="bm-net-cdp-port"
                className="bm-input"
                type="number"
                min={1}
                max={65535}
                step={1}
                value={cdpPort}
                disabled={busy !== null}
                aria-invalid={!(Number(cdpPort) >= 1 && Number(cdpPort) <= 65535)}
                onChange={(event) => setCdpPort(event.target.value)}
              />
              <p className="bm-field-hint">
                浏览器需以 --remote-debugging-port={cdpPort || '9222'}{' '}
                启动；未连接时自动回落为参数级拦截 + 事后告警。
              </p>
            </div>
          </div>
          <div className="bm-inline-form" style={{ marginTop: 'var(--space-3)' }}>
            <button
              type="button"
              className="bm-button bm-button--primary"
              disabled={busy !== null}
              onClick={() => void saveSettings()}
            >
              {busy === 'save' ? '保存中…' : '保存检测设置'}
            </button>
            <StatusBadge tone={degradation.degraded ? 'warn' : 'ok'}>
              {degradation.label}
            </StatusBadge>
          </div>
          <p className="bm-field-hint" style={{ marginTop: 'var(--space-3)' }}>
            支付表单触发的 ask 审批由 bmd 的审批队列维护：bm net approvals / bm net approve
            &lt;id&gt; / bm net reject &lt;id&gt;。金丝雀值用 bm net canary add &lt;value&gt;
            管理（仅本机配置，不进入策略快照与产物）。
          </p>
        </div>
      </section>

      <section className="bm-section" aria-labelledby="bm-net-trial-title">
        <div className="bm-section-head">
          <div>
            <h2 className="bm-section-title" id="bm-net-trial-title">
              URL 试算
            </h2>
            <p className="bm-section-note">
              在浏览器内按当前 net 配置离线判定一个 URL，展示规范化结果与命中规则；不访问网络。
            </p>
          </div>
        </div>
        <div className="bm-panel">
          <form className="bm-inline-form" onSubmit={runTrial} aria-label="URL 试算">
            <div className="bm-field" style={{ flex: 1, minWidth: 240 }}>
              <label htmlFor="bm-net-trial-url">待判定 URL</label>
              <input
                id="bm-net-trial-url"
                className="bm-input"
                value={trialUrl}
                placeholder="https://Example.COM.:443/path"
                autoComplete="off"
                spellCheck={false}
                onChange={(event) => setTrialUrl(event.target.value)}
              />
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
          {trial !== null ? (
            <div className="bm-alert" role="status" style={{ marginTop: 'var(--space-3)' }}>
              <Icon name={trial.status === 'deny' ? 'alert' : 'check'} size={16} />
              <div>
                <p>
                  <strong>
                    {trial.status === 'deny' ? 'DENY' : trial.status === 'skip' ? 'SKIP' : 'ALLOW'}
                  </strong>{' '}
                  {trial.canonical ?? trial.input}
                </p>
                <p>
                  {trial.reason ??
                    (trial.ruleId === undefined ? '未命中任何规则' : `命中规则 ${trial.ruleId}`)}
                </p>
                {trial.host !== undefined ? (
                  <p className="bm-field-hint">
                    规范化：host={trial.host}，port=
                    {trial.port === null || trial.port === undefined ? '默认' : trial.port}，
                    {trial.hadUserinfo === true ? '已移除 userinfo' : '无 userinfo'}，
                    {trial.hadTrailingDot === true ? '已去尾点' : '无尾点'}
                  </p>
                ) : null}
              </div>
            </div>
          ) : null}
        </div>
      </section>
    </div>
  );
}

export const netFeature: StudioFeatureDefinition = {
  id: 'net',
  title: '网络与浏览器',
  summary: 'URL 黑/白名单、支付与异常外发检测；CDP 未启用时降级为参数级拦截。',
  milestone: 'M3',
  dependencies: ['策略快照', '本机 bmd'],
  Component: NetFeaturePage,
};
