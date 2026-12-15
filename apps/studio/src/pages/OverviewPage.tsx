import { useCallback, useState } from 'react';
import { StudioApiError, saveConfig } from '../shared/api';
import { Icon, InlineError, LoadingLine, StatusBadge } from '../shared/ui';
import type { AuditEventSummary, BoundaryConfig, EnvironmentInfo } from '../shared/types';

interface FeatureCardModel {
  readonly id: string;
  readonly title: string;
  readonly description: string;
  readonly stage: string;
  readonly dependencies: string;
  readonly available: boolean;
}

const FEATURE_CARDS: readonly FeatureCardModel[] = [
  {
    id: 'guard',
    title: '守卫目录',
    description:
      '按目录路径设置 0–7 级 r/w/e，执行位只认 ExecAllowlist，越界判定留在本机并进入审计链。',
    stage: 'M2 · 已实现',
    dependencies: '策略快照 · bmd 审计',
    available: true,
  },
  {
    id: 'net',
    title: '网络与浏览器',
    description: '域名名单、支付动作与异常外发检测。CDP 未启用时降级为参数级判定并在界面明示。',
    stage: 'M3 · 已实现',
    dependencies: '策略快照 · bmd',
    available: true,
  },
  {
    id: 'app',
    title: '软件禁用',
    description: '对禁用软件做进程级采样与拦截，人类自行启动不误杀。',
    stage: 'M4 · 已实现',
    dependencies: '策略快照 · bmd',
    available: true,
  },
  {
    id: 'vault',
    title: '加密库',
    description: 'KEK / DEK 分层与 AES-256-GCM，注入式执行，明文不出守护进程。',
    stage: 'M5 · 已实现',
    dependencies: '2FA · bmd MCP 工具面',
    available: true,
  },
  {
    id: 'twoFactor',
    title: '双认证',
    description: 'TOTP 挑战与一次性 lease，绑定 intentDigest，批准动作也留证。',
    stage: 'M5 · 已实现',
    dependencies: '加密库 · bmd',
    available: true,
  },
  {
    id: 'scan',
    title: '脱敏扫描',
    description: '项目与 git 历史扫描、等级 L0–L4，默认不联网，报告默认隐藏命中值。',
    stage: 'M6 · 已实现',
    dependencies: '规则包 v1 · bmd',
    available: true,
  },
];

function decisionTone(kind: string): 'ok' | 'warn' | 'danger' | 'neutral' | 'info' {
  if (kind === 'pass') return 'ok';
  if (kind === 'ask') return 'warn';
  if (kind === 'deny' || kind === 'interrupt') return 'danger';
  if (kind === 'mask' || kind === 'quarantine') return 'info';
  return 'neutral';
}

function formatTime(value: string): string {
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return value;
  return date.toLocaleString('zh-CN', { hour12: false });
}

export function OverviewPage({
  config,
  environment,
  auditEvents,
  auditError,
  onConfigChange,
  onRefresh,
  refreshing,
}: {
  readonly config: BoundaryConfig;
  readonly environment: EnvironmentInfo | null;
  readonly auditEvents: readonly AuditEventSummary[];
  readonly auditError: string | null;
  readonly onConfigChange: (config: BoundaryConfig) => void;
  readonly onRefresh: () => Promise<void>;
  readonly refreshing: boolean;
}) {
  const [savingFeature, setSavingFeature] = useState(false);
  const [featureError, setFeatureError] = useState<string | null>(null);
  const guardEnabled = config.features?.guard !== false;
  const netEnabled = config.features?.net === true;
  const appEnabled = config.features?.app === true;
  const vaultEnabled = config.features?.vault === true;
  const twoFactorEnabled = config.features?.twoFactor === true;
  const scanEnabled = config.features?.scan === true;
  const rules = config.guard.rules ?? [];
  const allowlist = config.guard.execAllowlist ?? [];
  const shellEntries = allowlist.filter((entry) => entry.isShell === true);

  const toggleFeature = useCallback(
    async (id: 'guard' | 'net' | 'app' | 'vault' | 'twoFactor' | 'scan') => {
      setSavingFeature(true);
      setFeatureError(null);
      try {
        const enabled =
          id === 'guard'
            ? guardEnabled
            : id === 'net'
              ? netEnabled
              : id === 'app'
                ? appEnabled
                : id === 'vault'
                  ? vaultEnabled
                  : id === 'twoFactor'
                    ? twoFactorEnabled
                    : scanEnabled;
        const next: BoundaryConfig = {
          ...config,
          ...(id === 'vault' && config.vault === undefined ? { vault: {} } : {}),
          ...(id === 'twoFactor' && config.twoFactor === undefined ? { twoFactor: {} } : {}),
          ...(id === 'scan' && config.scan === undefined ? { scan: {} } : {}),
          features: { ...(config.features ?? {}), [id]: !enabled },
        };
        const response = await saveConfig(next);
        onConfigChange(response.config);
        if (
          response.netSync !== undefined &&
          (response.netSync.status === 'failed' || response.netSync.status === 'unavailable')
        ) {
          setFeatureError(response.netSync.message);
        }
        if (
          response.appSync !== undefined &&
          (response.appSync.status === 'failed' || response.appSync.status === 'unavailable')
        ) {
          setFeatureError(response.appSync.message);
        }
        if (
          response.vaultSync !== undefined &&
          (response.vaultSync.status === 'failed' || response.vaultSync.status === 'unavailable')
        ) {
          setFeatureError(response.vaultSync.message);
        }
        if (
          response.scanSync !== undefined &&
          (response.scanSync.status === 'failed' || response.scanSync.status === 'unavailable')
        ) {
          setFeatureError(response.scanSync.message);
        }
      } catch (error) {
        setFeatureError(
          error instanceof StudioApiError
            ? error.issues.length > 0
              ? `${error.message}：${error.issues.map((issue) => `${issue.path} ${issue.message}`).join('；')}`
              : error.message
            : error instanceof Error
              ? error.message
              : String(error),
        );
      } finally {
        setSavingFeature(false);
      }
    },
    [
      appEnabled,
      config,
      guardEnabled,
      netEnabled,
      onConfigChange,
      scanEnabled,
      twoFactorEnabled,
      vaultEnabled,
    ],
  );

  return (
    <div>
      <header className="bm-page-head">
        <div>
          <h1 className="bm-page-title">先划边界，再让 AI 动手。</h1>
          <p className="bm-lede">
            Boundary Manager
            把「它能碰什么、碰的时候留下什么证据、越界时如何被拦住」做成一份可审阅的本地配置。
            当前页面只负责守卫目录与合规留证的最小闭环，不替你假装有更强的隔离。
          </p>
        </div>
        <div className="bm-hero-card" aria-label="当前策略摘要">
          <StatusBadge tone="info">防护模式：软约束 · 可审计</StatusBadge>
          <span className="bm-hero-number" style={{ marginTop: 'var(--space-4)' }}>
            {rules.length}
          </span>
          <p className="bm-hero-label">条守卫规则，{allowlist.length} 条 ExecAllowlist 登记</p>
          <div className="bm-hero-split">
            <div className="bm-mini-stat">
              <strong>{shellEntries.length}</strong>
              <span>shell / 运行时条目</span>
            </div>
            <div className="bm-mini-stat">
              <strong>{environment?.snapshot?.version ?? '—'}</strong>
              <span>活跃策略快照版本</span>
            </div>
          </div>
        </div>
      </header>

      {environment !== null && !environment.deviceKeyExists ? (
        <div className="bm-alert bm-alert--danger">
          <Icon name="alert" size={18} />
          <p>
            <strong>缺少本机设备验签密钥</strong>
            生成插件与快照验签都会 fail-closed。请先在本机初始化并启动 bmd，然后刷新此页。
          </p>
        </div>
      ) : null}
      {environment !== null && !environment.daemon.running ? (
        <div className="bm-alert bm-alert--warn" style={{ marginTop: 'var(--space-3)' }}>
          <Icon name="clock" size={18} />
          <p>
            <strong>守护进程未运行</strong>
            插件会按策略快照的降级模式运行；判定事件先写入本机 spool，bmd
            恢复后自动重放。可在下方环境检测中查看数据目录。
          </p>
        </div>
      ) : null}
      {environment?.snapshot?.expired === true ? (
        <div className="bm-alert bm-alert--warn" style={{ marginTop: 'var(--space-3)' }}>
          <Icon name="clock" size={18} />
          <p>
            <strong>活跃策略快照已过期</strong>
            插件会继续使用旧策略并提升日志等级；再次生成产物会签发新的快照版本。
          </p>
        </div>
      ) : null}

      <section className="bm-section" aria-labelledby="bm-env-title">
        <div className="bm-section-head">
          <h2 className="bm-section-title" id="bm-env-title">
            环境检测
          </h2>
          <button
            type="button"
            className="bm-button bm-button--ghost bm-button--small"
            onClick={() => void onRefresh()}
            disabled={refreshing}
          >
            <Icon name="refresh" size={14} />
            {refreshing ? '检测中…' : '重新检测'}
          </button>
        </div>
        <div className="bm-panel">
          {environment === null ? (
            <LoadingLine>正在读取运行环境…</LoadingLine>
          ) : (
            <dl className="bm-facts">
              <div className="bm-fact">
                <dt>操作系统</dt>
                <dd>
                  {environment.platform} · {environment.arch} · {environment.osRelease}
                </dd>
              </div>
              <div className="bm-fact">
                <dt>Node.js</dt>
                <dd>{environment.node}</dd>
              </div>
              <div className="bm-fact">
                <dt>DSH 工作站</dt>
                <dd>
                  {environment.dsh.installed
                    ? `${environment.dsh.version ?? '版本未识别'} · ${environment.dsh.capabilities.length} 项能力位`
                    : '未检测到可用 dsh'}
                </dd>
              </div>
              <div className="bm-fact">
                <dt>守护进程</dt>
                <dd>
                  {environment.daemon.running
                    ? `运行中 · 127.0.0.1:${environment.daemon.port ?? '?'} · protocol ${
                        environment.daemon.protocolVersion ?? '?'
                      }`
                    : '未运行'}
                </dd>
              </div>
              <div className="bm-fact">
                <dt>验签密钥</dt>
                <dd>{environment.deviceKeyExists ? '设备密钥已就绪（仅本机数据目录）' : '缺失'}</dd>
              </div>
              <div className="bm-fact">
                <dt>活跃策略快照</dt>
                <dd>
                  {environment.snapshot
                    ? `v${environment.snapshot.version} · ${environment.snapshot.expired ? '已过期' : '有效'} · 到期 ${formatTime(environment.snapshot.expiresAt)}`
                    : '无'}
                </dd>
              </div>
              <div className="bm-fact">
                <dt>数据目录</dt>
                <dd>{environment.dataDir}</dd>
              </div>
              <div className="bm-fact">
                <dt>当前配置</dt>
                <dd>{environment.configPath}</dd>
              </div>
            </dl>
          )}
        </div>
      </section>

      <section className="bm-section" aria-labelledby="bm-features-title">
        <div className="bm-section-head">
          <h2 className="bm-section-title" id="bm-features-title">
            功能开关
          </h2>
          <p className="bm-section-note">依赖与后续里程碑都写在卡片里，未实现的开关保持禁用。</p>
        </div>
        {featureError !== null ? <InlineError>{featureError}</InlineError> : null}
        <div className="bm-feature-grid">
          {FEATURE_CARDS.map((feature) => {
            const isGuard = feature.id === 'guard';
            const isNet = feature.id === 'net';
            const isApp = feature.id === 'app';
            const isVault = feature.id === 'vault';
            const isTwoFactor = feature.id === 'twoFactor';
            const isScan = feature.id === 'scan';
            const checked = isGuard
              ? guardEnabled
              : isNet
                ? netEnabled
                : isApp
                  ? appEnabled
                  : isVault
                    ? vaultEnabled
                    : isTwoFactor
                      ? twoFactorEnabled
                      : isScan
                        ? scanEnabled
                        : false;
            return (
              <article
                className={`bm-feature-card${feature.available ? ' bm-feature-card--wide' : ''}`}
                key={feature.id}
              >
                <div className="bm-feature-head">
                  <div>
                    <h3 className="bm-feature-title">{feature.title}</h3>
                    <p className="bm-panel-sub">{feature.stage}</p>
                  </div>
                  <button
                    type="button"
                    className="bm-switch"
                    role="switch"
                    aria-checked={checked}
                    aria-label={`${feature.title}开关`}
                    disabled={!feature.available || savingFeature}
                    onClick={() => {
                      if (isGuard) void toggleFeature('guard');
                      else if (isNet) void toggleFeature('net');
                      else if (isApp) void toggleFeature('app');
                      else if (isVault) void toggleFeature('vault');
                      else if (isTwoFactor) void toggleFeature('twoFactor');
                      else if (isScan) void toggleFeature('scan');
                    }}
                  >
                    <span>{checked ? '已启用' : feature.available ? '已停用' : '不可用'}</span>
                    <span className="bm-switch-track" aria-hidden="true" />
                  </button>
                </div>
                <p className="bm-feature-desc">{feature.description}</p>
                <div className="bm-feature-meta">
                  <span>依赖：{feature.dependencies}</span>
                </div>
              </article>
            );
          })}
        </div>
      </section>

      <section className="bm-section" aria-labelledby="bm-audit-title">
        <div className="bm-section-head">
          <h2 className="bm-section-title" id="bm-audit-title">
            最近判定
          </h2>
          <p className="bm-section-note">
            来自本机审计链的只读尾部；导出证据包在「产物与证据」页。
          </p>
        </div>
        <div className="bm-panel">
          {auditError !== null ? <InlineError>{auditError}</InlineError> : null}
          {auditEvents.length === 0 ? (
            <div className="bm-empty">
              还没有审计事件。启动 bmd、安装生成的插件并触发一次工具调用后，这里会出现判定记录。
            </div>
          ) : (
            <div className="bm-table-wrap">
              <table className="bm-table">
                <thead>
                  <tr>
                    <th scope="col">时间</th>
                    <th scope="col">判定</th>
                    <th scope="col">工具 / 动作</th>
                    <th scope="col">规则与理由</th>
                  </tr>
                </thead>
                <tbody>
                  {auditEvents.slice(0, 10).map((event) => (
                    <tr key={event.id}>
                      <td>{formatTime(event.ts)}</td>
                      <td>
                        {event.decision === undefined ? (
                          <StatusBadge tone="neutral">{event.kind}</StatusBadge>
                        ) : (
                          <StatusBadge tone={decisionTone(event.decision.kind)}>
                            {event.decision.kind}
                          </StatusBadge>
                        )}
                      </td>
                      <td>
                        {event.action === undefined
                          ? '—'
                          : `${event.action.kind} · ${event.action.raw?.tool ?? ''}`}
                      </td>
                      <td>
                        {event.decision?.ruleId === undefined ? '—' : event.decision.ruleId}
                        {event.decision?.reason === undefined ? '' : ` · ${event.decision.reason}`}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </section>
    </div>
  );
}
