import { useEffect, useState } from 'react';
import { StudioApiError, buildArtifact, saveConfig } from '../shared/api';
import { Icon, InlineError, StatusBadge } from '../shared/ui';
import type { ApiIssue, BoundaryConfig, BuildResponse, EnvironmentInfo } from '../shared/types';

const DSH_RANGE = '^0.3.0-rc.1';

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function GeneratePage({
  config,
  environment,
  onConfigChange,
  onGenerated,
  onOpenArtifacts,
}: {
  readonly config: BoundaryConfig;
  readonly environment: EnvironmentInfo | null;
  readonly onConfigChange: (config: BoundaryConfig) => void;
  readonly onGenerated: (response: BuildResponse) => void;
  readonly onOpenArtifacts: () => void;
}) {
  const [profile, setProfile] = useState(config.profile ?? 'work');
  const [packageVersion, setPackageVersion] = useState(config.artifact?.packageVersion ?? '0.1.0');
  const [includeOfflineSnapshot, setIncludeOfflineSnapshot] = useState(
    config.artifact?.includeOfflineSnapshot !== false,
  );
  const [autoStartDaemon, setAutoStartDaemon] = useState(config.artifact?.autoStartDaemon === true);
  const [mcpPortPolicy, setMcpPortPolicy] = useState<'none' | 'placeholder'>(
    config.artifact?.mcpPortPolicy ?? 'none',
  );
  const [ttlSeconds, setTtlSeconds] = useState(config.snapshot?.ttlSeconds ?? 86400);
  const [issues, setIssues] = useState<readonly ApiIssue[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [building, setBuilding] = useState(false);
  const [saving, setSaving] = useState(false);
  const [result, setResult] = useState<BuildResponse | null>(null);

  useEffect(() => {
    setProfile(config.profile ?? 'work');
    setPackageVersion(config.artifact?.packageVersion ?? '0.1.0');
    setIncludeOfflineSnapshot(config.artifact?.includeOfflineSnapshot !== false);
    setAutoStartDaemon(config.artifact?.autoStartDaemon === true);
    setMcpPortPolicy(config.artifact?.mcpPortPolicy ?? 'none');
    setTtlSeconds(config.snapshot?.ttlSeconds ?? 86400);
  }, [config]);

  const buildNextConfig = (): BoundaryConfig => ({
    ...config,
    profile: profile.trim() === '' ? 'work' : profile.trim(),
    artifact: {
      ...(config.artifact ?? {}),
      packageVersion: packageVersion.trim(),
      includeOfflineSnapshot,
      autoStartDaemon,
      mcpPortPolicy,
    },
    snapshot: { ...(config.snapshot ?? {}), ttlSeconds: Number(ttlSeconds) },
  });

  const collectIssues = (error: unknown): void => {
    if (error instanceof StudioApiError) {
      setIssues(error.issues);
      setError(error.issues.length === 0 ? error.message : error.message);
    } else {
      setIssues([]);
      setError(messageOf(error));
    }
  };

  const save = async (showMessage: boolean): Promise<boolean> => {
    setSaving(true);
    setError(null);
    setIssues([]);
    if (showMessage) setMessage(null);
    try {
      const response = await saveConfig(buildNextConfig());
      onConfigChange(response.config);
      if (showMessage) setMessage('配置已保存。');
      return true;
    } catch (caught) {
      collectIssues(caught);
      return false;
    } finally {
      setSaving(false);
    }
  };

  const generate = async (): Promise<void> => {
    setBuilding(true);
    setError(null);
    setIssues([]);
    setMessage(null);
    setResult(null);
    try {
      const saved = await save(false);
      if (!saved) return;
      const response = await buildArtifact();
      setResult(response);
      onGenerated(response);
    } catch (caught) {
      collectIssues(caught);
    } finally {
      setBuilding(false);
    }
  };

  const deviceKeyReady = environment?.deviceKeyExists === true;

  return (
    <div>
      <header className="bm-page-head">
        <div>
          <h1 className="bm-page-title bm-page-title--compact">生成产物</h1>
          <p className="bm-lede">
            把当前守卫规则与 ExecAllowlist 编译成签名策略快照，再生成可安装的 DSH
            插件压缩包。同一配置在快照有效期内重复生成，除清单时间外保持字节一致。
          </p>
        </div>
        <div className="bm-hero-card">
          <StatusBadge tone={deviceKeyReady ? 'ok' : 'danger'}>
            {deviceKeyReady ? '设备密钥就绪' : '缺少设备密钥'}
          </StatusBadge>
          <span className="bm-hero-number" style={{ marginTop: 'var(--space-4)' }}>
            {(config.guard.rules ?? []).length}
          </span>
          <p className="bm-hero-label">条规则将写入签名快照</p>
        </div>
      </header>

      {!deviceKeyReady ? (
        <div className="bm-alert bm-alert--danger">
          <Icon name="alert" size={18} />
          <p>
            <strong>还不能生成</strong>
            本机缺少 bmd 设备验签密钥。请先运行 bmd 完成初始化；密钥不会进入产物。
          </p>
        </div>
      ) : null}
      {environment?.daemon.running === false ? (
        <div className="bm-alert bm-alert--warn" style={{ marginTop: 'var(--space-3)' }}>
          <Icon name="clock" size={18} />
          <p>
            <strong>bmd 当前未运行</strong>
            生成器仍可使用已有设备密钥与数据库签发/复用快照，但建议先启动 bmd
            以便安装后立即上报审计事件。
          </p>
        </div>
      ) : null}

      <div className="bm-guard-layout">
        <section className="bm-panel">
          <div className="bm-panel-head">
            <div>
              <h2 className="bm-panel-title">产物选项</h2>
              <p className="bm-panel-sub">
                engines.dsh 固定为 {DSH_RANGE}；codex / claude-code 仍是 v2 预留。
              </p>
            </div>
          </div>
          {error !== null ? <InlineError>{error}</InlineError> : null}
          {issues.length > 0 ? (
            <div className="bm-error" role="alert">
              <Icon name="alert" size={16} />
              <div>
                <strong>配置校验失败，未生成产物</strong>
                <ul className="bm-steps">
                  {issues.map((issue) => (
                    <li key={`${issue.path}-${issue.code}`}>
                      <span className="bm-code">{issue.path}</span>：{issue.message}
                    </li>
                  ))}
                </ul>
              </div>
            </div>
          ) : null}
          {message !== null ? (
            <div className="bm-alert">
              <Icon name="check" size={16} />
              <p>{message}</p>
            </div>
          ) : null}
          <form
            className="bm-form-grid"
            style={{ marginTop: 'var(--space-4)' }}
            onSubmit={(event) => {
              event.preventDefault();
              void generate();
            }}
          >
            <div className="bm-field">
              <label htmlFor="bm-gen-profile">配置档案（profile）</label>
              <input
                id="bm-gen-profile"
                className="bm-input"
                value={profile}
                onChange={(event) => setProfile(event.target.value)}
              />
              <p className="bm-field-hint">随配置保存，用于区分工作 / 个人 / 客户规则集。</p>
            </div>
            <div className="bm-field">
              <label htmlFor="bm-gen-version">产物包版本</label>
              <input
                id="bm-gen-version"
                className="bm-input"
                value={packageVersion}
                onChange={(event) => setPackageVersion(event.target.value)}
              />
              <p className="bm-field-hint">SemVer，例如 0.1.0。</p>
            </div>
            <div className="bm-field">
              <label htmlFor="bm-gen-ttl">策略快照 TTL（秒）</label>
              <input
                id="bm-gen-ttl"
                className="bm-input"
                type="number"
                min={1}
                value={ttlSeconds}
                onChange={(event) => setTtlSeconds(Number(event.target.value))}
              />
              <p className="bm-field-hint">仅在签发新快照时使用；快照一致时复用活跃快照。</p>
            </div>
            <div className="bm-field">
              <label htmlFor="bm-gen-mcp">MCP 客户端策略</label>
              <select
                id="bm-gen-mcp"
                className="bm-select"
                value={mcpPortPolicy}
                onChange={(event) =>
                  setMcpPortPolicy(event.target.value === 'placeholder' ? 'placeholder' : 'none')
                }
              >
                <option value="none">none · M2 不挂载 MCP</option>
                <option value="placeholder">placeholder · 预留端口策略</option>
              </select>
              <p className="bm-field-hint">M5 的密钥 / 2FA 工具面落地后才启用实际客户端。</p>
            </div>
            <div className="bm-field bm-field--full">
              <label className="bm-checkbox">
                <input
                  type="checkbox"
                  checked={includeOfflineSnapshot}
                  onChange={(event) => setIncludeOfflineSnapshot(event.target.checked)}
                />
                在 bundle 内包含离线策略快照 policy.snapshot.json
              </label>
              <p className="bm-field-hint">
                包含时插件可离线验签并在断网 / 守护进程停机时按快照降级；不包含时插件启动后需从本机
                daemon 拉取。
              </p>
            </div>
            <div className="bm-field bm-field--full">
              <label className="bm-checkbox">
                <input
                  type="checkbox"
                  checked={autoStartDaemon}
                  onChange={(event) => setAutoStartDaemon(event.target.checked)}
                />
                在安装时尝试自动拉起守护进程（记录在产物选项里）
              </label>
              <p className="bm-field-hint">
                自动拉起 / 开机自启由 M7 安装器实现；M2 生成器会把这个选择写入 MANIFEST.json 的
                options，但不谎称已经生效。
              </p>
            </div>
            <div className="bm-field bm-field--full">
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 'var(--space-3)' }}>
                <button
                  type="submit"
                  className={`bm-button bm-button--primary${building ? ' is-loading' : ''}`}
                  disabled={building || saving || !deviceKeyReady}
                >
                  <Icon name="generate" size={16} />
                  {building ? '生成中…' : '生成并打包'}
                </button>
                <button
                  type="button"
                  className="bm-button"
                  disabled={saving || building}
                  onClick={() => void save(true)}
                >
                  {saving ? '保存中…' : '只保存配置'}
                </button>
              </div>
            </div>
          </form>
        </section>

        <div className="bm-guard-side">
          <section className="bm-panel">
            <div className="bm-panel-head">
              <div>
                <h2 className="bm-panel-title">生成前检查</h2>
                <p className="bm-panel-sub">不满足时生成器会直接报错，不会产出半成品。</p>
              </div>
            </div>
            <ul className="bm-steps">
              <li>
                <StatusBadge tone={deviceKeyReady ? 'ok' : 'danger'}>
                  {deviceKeyReady ? '通过' : '阻塞'}
                </StatusBadge>{' '}
                本机设备密钥存在且只存在于数据目录
              </li>
              <li>
                <StatusBadge tone={environment?.dsh.installed ? 'ok' : 'warn'}>
                  {environment?.dsh.installed ? '已检测到' : '未检测到'}
                </StatusBadge>{' '}
                DSH 工作站（生成不需要已安装，安装时需要）
              </li>
              <li>
                <StatusBadge tone={(config.guard.rules ?? []).length > 0 ? 'info' : 'warn'}>
                  {(config.guard.rules ?? []).length > 0 ? '有规则' : '空规则'}
                </StatusBadge>{' '}
                空规则意味着只记录判定，不做路径拒绝
              </li>
            </ul>
            <p className="bm-field-hint" style={{ marginTop: 'var(--space-3)' }}>
              输出目录：{environment?.artifactsDir ?? '读取环境中…'}
            </p>
          </section>

          {result !== null ? (
            <section className="bm-panel">
              <div className="bm-panel-head">
                <div>
                  <h2 className="bm-panel-title">已生成</h2>
                  <p className="bm-panel-sub">
                    {result.result.name}@{result.result.version} · 快照 v
                    {result.result.snapshotVersion}
                  </p>
                </div>
                <button
                  type="button"
                  className="bm-button bm-button--ghost bm-button--small"
                  onClick={onOpenArtifacts}
                >
                  查看产物
                </button>
              </div>
              <dl className="bm-detail-grid">
                <div className="bm-detail-block">
                  <dt>产物目录</dt>
                  <dd>{result.result.artifactDir}</dd>
                </div>
                <div className="bm-detail-block">
                  <dt>压缩包</dt>
                  <dd>{result.result.zipPath}</dd>
                </div>
                <div className="bm-detail-block">
                  <dt>MANIFEST sha256</dt>
                  <dd>{result.result.manifestSha256}</dd>
                </div>
                <div className="bm-detail-block">
                  <dt>校验和</dt>
                  <dd>{result.result.zipSha256}</dd>
                </div>
              </dl>
            </section>
          ) : null}
        </div>
      </div>
    </div>
  );
}
