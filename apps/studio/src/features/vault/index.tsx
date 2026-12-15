import { useCallback, useEffect, useState, type FormEvent } from 'react';
import {
  StudioApiError,
  approveTwoFactorChallenge,
  configWithVaultEnabled,
  createTwoFactorChallenge,
  createVaultEntry,
  deleteVaultEntry,
  denyTwoFactorChallenge,
  enrollTotp,
  getTwoFactorChallenges,
  getTwoFactorStatus,
  getVaultEntries,
  getVaultStatus,
  purgeVaultEntry,
  rotateVaultEntry,
  saveConfig,
  type TwoFactorApproveResponse,
  type TwoFactorChallengeSummary,
  type TwoFactorEnrollment,
  type TwoFactorStatusResponse,
  type VaultEntryMetadata,
  type VaultStatusResponse,
} from '../../shared/api';
import { Icon, InlineError, StatusBadge } from '../../shared/ui';
import type { StudioFeatureDefinition, StudioFeatureProps } from '../../shared/studio-feature';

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

function challengeTone(
  status: TwoFactorChallengeSummary['status'],
): 'ok' | 'warn' | 'danger' | 'neutral' | 'info' {
  if (status === 'approved') return 'ok';
  if (status === 'pending') return 'warn';
  if (status === 'denied') return 'danger';
  return 'neutral';
}

function challengeLabel(status: TwoFactorChallengeSummary['status']): string {
  if (status === 'pending') return '待批准';
  if (status === 'approved') return '已批准';
  if (status === 'denied') return '已拒绝';
  return '已过期';
}

export function VaultFeaturePage({ config, onConfigChange }: StudioFeatureProps) {
  const vaultEnabled = config.features?.vault === true;
  const twoFactorEnabled = config.features?.twoFactor === true;
  const [status, setStatus] = useState<VaultStatusResponse | null>(null);
  const [entries, setEntries] = useState<readonly VaultEntryMetadata[]>([]);
  const [busy, setBusy] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const [name, setName] = useState('');
  const [value, setValue] = useState('');
  const [purpose, setPurpose] = useState('');
  const [tags, setTags] = useState('');
  const [note, setNote] = useState('');

  const load = useCallback(async () => {
    try {
      const [nextStatus, nextEntries] = await Promise.all([getVaultStatus(), getVaultEntries()]);
      setStatus(nextStatus);
      setEntries(nextEntries.entries);
      setError(null);
    } catch (caught) {
      setStatus(null);
      setEntries([]);
      setError(messageOf(caught));
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const enableVault = async (): Promise<boolean> => {
    if (config.features?.vault === true) return true;
    try {
      const response = await saveConfig(configWithVaultEnabled(config, config.vault ?? {}));
      onConfigChange(response.config);
      if (
        response.vaultSync !== undefined &&
        (response.vaultSync.status === 'failed' || response.vaultSync.status === 'unavailable')
      ) {
        setError(response.vaultSync.message);
        return false;
      }
      return true;
    } catch (caught) {
      setError(messageOf(caught));
      return false;
    }
  };

  const turnOn = async (): Promise<void> => {
    setBusy('enable');
    setMessage(null);
    setError(null);
    try {
      const ok = await enableVault();
      if (ok) {
        const response = await saveConfig(configWithVaultEnabled(config, config.vault ?? {}));
        onConfigChange(response.config);
        setMessage('加密库已启用（features.vault=true），配置已 best-effort 同步到 bmd。');
      }
      await load();
    } catch (caught) {
      setError(messageOf(caught));
    } finally {
      setBusy(null);
    }
  };

  const submitEntry = async (event: FormEvent): Promise<void> => {
    event.preventDefault();
    if (busy !== null) return;
    if (name.trim() === '' || value === '') {
      setError('条目名称与值都不能为空。');
      return;
    }
    setBusy('entry');
    setMessage(null);
    setError(null);
    try {
      if (!(await enableVault())) return;
      await createVaultEntry({
        name: name.trim(),
        value,
        ...(purpose.trim() === '' ? {} : { purpose: purpose.trim() }),
        tags: tags
          .split(',')
          .map((tag) => tag.trim())
          .filter((tag) => tag !== ''),
        ...(note.trim() === '' ? {} : { note: note.trim() }),
      });
      setValue('');
      setName('');
      setPurpose('');
      setTags('');
      setNote('');
      setMessage('条目已写入：值只在 bmd 进程内加密保存，界面与列表不会显示明文。');
      await load();
    } catch (caught) {
      setError(messageOf(caught));
    } finally {
      setBusy(null);
    }
  };

  const runEntryAction = async (
    key: string,
    entryName: string,
    action: () => Promise<unknown>,
    success: string,
  ): Promise<void> => {
    if (busy !== null) return;
    setBusy(key);
    setMessage(null);
    setError(null);
    try {
      await action();
      setMessage(success);
      await load();
    } catch (caught) {
      setError(messageOf(caught));
    } finally {
      setBusy(null);
    }
  };

  return (
    <div>
      <header className="bm-page-head">
        <div>
          <h1 className="bm-page-title bm-page-title--compact">加密库</h1>
          <p className="bm-lede">
            条目值以 AES-256-GCM 加密存储：KEK 由 Windows DPAPI（当前用户）保护，每个版本独立 DEK，
            AAD 绑定名称、版本、用途与所有者。守护进程只在自身进程内解密；注入式执行（
            <code>bm.secret.use</code>）把明文注入子进程环境变量并返回脱敏摘要，读取式（
            <code>bm.secret.read</code>）必须经 2FA 一次性租约。
          </p>
        </div>
        <div className="bm-hero-card">
          <StatusBadge tone={vaultEnabled ? 'ok' : 'neutral'}>
            {vaultEnabled ? '加密库已启用' : '加密库未启用'}
          </StatusBadge>
          <span className="bm-hero-number" style={{ marginTop: 'var(--space-4)' }}>
            {status === null ? '—' : status.entries.active}
          </span>
          <p className="bm-hero-label">条活跃加密条目</p>
          <div className="bm-hero-split">
            <div className="bm-mini-stat">
              <strong>{status === null ? '—' : status.kekProvider.id}</strong>
              <span>KEK provider</span>
            </div>
            <div className="bm-mini-stat">
              <strong>
                {status === null ? '—' : status.twoFactor.totpEnrolled ? '已登记' : '未登记'}
              </strong>
              <span>TOTP</span>
            </div>
          </div>
        </div>
      </header>

      {!vaultEnabled ? (
        <div className="bm-alert bm-alert--warn">
          <Icon name="alert" size={18} />
          <p>
            <strong>加密库尚未启用</strong>
            当前 features.vault=false：策略快照不含 secret 规则，bmd 的 secret 工具也会拒绝访问。
            点击「启用加密库」或写入条目会自动启用并同步到 bmd。
          </p>
        </div>
      ) : null}
      {!twoFactorEnabled ? (
        <div className="bm-alert bm-alert--warn" style={{ marginTop: 'var(--space-3)' }}>
          <Icon name="alert" size={18} />
          <p>
            <strong>双因素认证尚未启用</strong>
            当前 features.twoFactor=false：<code>bm.secret.read</code> 会按 fail-closed 拒绝。
            请在「双认证」页启用并登记 TOTP（或使用人工确认兜底）。
          </p>
        </div>
      ) : null}
      {status === null && error !== null ? (
        <div className="bm-alert bm-alert--warn" style={{ marginTop: 'var(--space-3)' }}>
          <Icon name="clock" size={18} />
          <p>
            <strong>bmd 不可用</strong>
            {error}
          </p>
        </div>
      ) : null}
      {message !== null ? (
        <div className="bm-alert" style={{ marginTop: 'var(--space-3)' }}>
          <Icon name="check" size={16} />
          <p>{message}</p>
        </div>
      ) : null}
      {error !== null && status !== null ? (
        <div style={{ marginTop: 'var(--space-3)' }}>
          <InlineError>{error}</InlineError>
        </div>
      ) : null}

      <section className="bm-section" aria-labelledby="bm-vault-status-title">
        <div className="bm-section-head">
          <div>
            <h2 className="bm-section-title" id="bm-vault-status-title">
              模块状态
            </h2>
            <p className="bm-section-note">
              来自 bmd 的 /v1/vault/status；界面只显示元数据与状态，不显示任何明文值。
            </p>
          </div>
          <button
            type="button"
            className="bm-button bm-button--ghost bm-button--small"
            disabled={busy !== null}
            onClick={() => void load()}
          >
            <Icon name="refresh" size={14} />
            刷新
          </button>
        </div>
        <div className="bm-panel">
          <div className="bm-inline-form" style={{ marginTop: 0 }}>
            <button
              type="button"
              className="bm-button bm-button--primary"
              disabled={busy !== null || vaultEnabled}
              onClick={() => void turnOn()}
            >
              {busy === 'enable' ? '保存中…' : vaultEnabled ? '已启用' : '启用加密库'}
            </button>
            <span className="bm-field-hint">
              启用会保存 features.vault=true 并 best-effort 同步 vault/twoFactor 配置到 bmd。
            </span>
          </div>
          {status === null ? (
            <p className="bm-field-hint" style={{ marginTop: 'var(--space-3)' }}>
              {error ?? '正在读取模块状态…'}
            </p>
          ) : (
            <dl className="bm-facts" style={{ marginTop: 'var(--space-4)' }}>
              <div className="bm-fact">
                <dt>KEK provider</dt>
                <dd>
                  {status.kekProvider.id} · osBound={status.kekProvider.osBound ? 'true' : 'false'}{' '}
                  · {status.kekProvider.description}
                </dd>
              </div>
              <div className="bm-fact">
                <dt>条目</dt>
                <dd>
                  活跃 {status.entries.active} 条 · 已软删除 {status.entries.deleted} 条 · 总计{' '}
                  {status.entries.total} 条
                </dd>
              </div>
              <div className="bm-fact">
                <dt>MCP 工具面</dt>
                <dd>
                  {status.mcp.endpoint} · {status.mcp.tools.join(' / ')}
                </dd>
              </div>
              <div className="bm-fact">
                <dt>配置</dt>
                <dd>
                  mode={status.config.vault.mode ?? 'blacklist'} · allowUse=
                  {status.config.vault.allowUse === false ? 'false' : 'true'} · {status.configPath}
                </dd>
              </div>
            </dl>
          )}
        </div>
      </section>

      <section className="bm-section" aria-labelledby="bm-vault-entries-title">
        <div className="bm-section-head">
          <div>
            <h2 className="bm-section-title" id="bm-vault-entries-title">
              加密条目
            </h2>
            <p className="bm-section-note">
              写入后只返回元数据；「轮换」用新 DEK
              重加密并递增版本号，「删除」为软删除，「彻底清除」删除全部密文版本。
            </p>
          </div>
        </div>
        <div className="bm-panel">
          <div className="bm-panel-head">
            <div>
              <h2 className="bm-panel-title">写入条目</h2>
              <p className="bm-panel-sub">
                值只在浏览器到本机 bmd 的受鉴权请求中传输一次，随后以密文保存于 vault.db。
              </p>
            </div>
          </div>
          <form onSubmit={(event) => void submitEntry(event)} aria-label="加密条目表单">
            <div className="bm-form-grid">
              <div className="bm-field">
                <label htmlFor="bm-vault-name">名称（name）</label>
                <input
                  id="bm-vault-name"
                  className="bm-input"
                  value={name}
                  placeholder="例如 PROD_API_KEY"
                  autoComplete="off"
                  spellCheck={false}
                  disabled={busy !== null}
                  onChange={(event) => setName(event.target.value)}
                />
              </div>
              <div className="bm-field">
                <label htmlFor="bm-vault-purpose">用途（purpose，可选）</label>
                <input
                  id="bm-vault-purpose"
                  className="bm-input"
                  value={purpose}
                  placeholder="例如 deploy / api"
                  disabled={busy !== null}
                  onChange={(event) => setPurpose(event.target.value)}
                />
              </div>
              <div className="bm-field bm-field--full">
                <label htmlFor="bm-vault-value">值（value；保存后不再显示）</label>
                <input
                  id="bm-vault-value"
                  className="bm-input"
                  type="password"
                  value={value}
                  placeholder="只在本机加密保存，界面与 MCP list 都不会返回"
                  autoComplete="new-password"
                  spellCheck={false}
                  disabled={busy !== null}
                  onChange={(event) => setValue(event.target.value)}
                />
              </div>
              <div className="bm-field">
                <label htmlFor="bm-vault-tags">标签（逗号分隔，可选）</label>
                <input
                  id="bm-vault-tags"
                  className="bm-input"
                  value={tags}
                  placeholder="例如 prod, billing"
                  disabled={busy !== null}
                  onChange={(event) => setTags(event.target.value)}
                />
              </div>
              <div className="bm-field">
                <label htmlFor="bm-vault-note">备注（可选，明文元数据）</label>
                <input
                  id="bm-vault-note"
                  className="bm-input"
                  value={note}
                  placeholder="不要在这里写秘密值"
                  disabled={busy !== null}
                  onChange={(event) => setNote(event.target.value)}
                />
              </div>
            </div>
            <div className="bm-inline-form" style={{ marginTop: 'var(--space-3)' }}>
              <button
                type="submit"
                className="bm-button bm-button--primary"
                disabled={busy !== null}
              >
                {busy === 'entry' ? '保存中…' : '加密保存条目'}
              </button>
            </div>
          </form>
        </div>

        <div className="bm-panel" style={{ marginTop: 'var(--space-4)' }}>
          <div className="bm-panel-head">
            <div>
              <h2 className="bm-panel-title">当前条目（{entries.length}）</h2>
              <p className="bm-panel-sub">只包含元数据；值恒为密文。</p>
            </div>
          </div>
          {entries.length === 0 ? (
            <div className="bm-empty">还没有加密条目。写入第一条条目后，值只以密文保存。</div>
          ) : (
            <div className="bm-table-wrap">
              <table className="bm-table">
                <thead>
                  <tr>
                    <th scope="col">名称</th>
                    <th scope="col">用途 / 标签</th>
                    <th scope="col">版本</th>
                    <th scope="col">更新时间</th>
                    <th scope="col">操作</th>
                  </tr>
                </thead>
                <tbody>
                  {entries.map((entry) => (
                    <tr key={entry.name}>
                      <td>{entry.name}</td>
                      <td>
                        {entry.purpose}
                        {entry.tags.length === 0 ? '' : ` · ${entry.tags.join(', ')}`}
                        {entry.note === undefined ? '' : ` · ${entry.note}`}
                      </td>
                      <td>v{entry.version}</td>
                      <td>{formatTime(entry.updatedAt)}</td>
                      <td>
                        <div
                          className="bm-inline-form"
                          style={{ marginTop: 0, gap: 'var(--space-2)' }}
                        >
                          <button
                            type="button"
                            className="bm-button bm-button--ghost bm-button--small"
                            disabled={busy !== null}
                            onClick={() =>
                              void runEntryAction(
                                `rotate:${entry.name}`,
                                entry.name,
                                () => rotateVaultEntry(entry.name),
                                `已轮换条目 ${entry.name}（新 DEK，版本号 +1）。`,
                              )
                            }
                          >
                            轮换
                          </button>
                          <button
                            type="button"
                            className="bm-button bm-button--ghost bm-button--small"
                            disabled={busy !== null}
                            onClick={() =>
                              void runEntryAction(
                                `delete:${entry.name}`,
                                entry.name,
                                () => deleteVaultEntry(entry.name),
                                `已软删除条目 ${entry.name}。`,
                              )
                            }
                          >
                            删除
                          </button>
                          <button
                            type="button"
                            className="bm-button bm-button--ghost bm-button--small"
                            title={`彻底清除 ${entry.name}`}
                            aria-label={`彻底清除条目 ${entry.name}`}
                            disabled={busy !== null}
                            onClick={() => {
                              if (
                                typeof window !== 'undefined' &&
                                !window.confirm(
                                  `彻底清除条目 ${entry.name} 及其全部密文版本？此操作不可恢复。`,
                                )
                              ) {
                                return;
                              }
                              void runEntryAction(
                                `purge:${entry.name}`,
                                entry.name,
                                () => purgeVaultEntry(entry.name),
                                `已彻底清除条目 ${entry.name}。`,
                              );
                            }}
                          >
                            <Icon name="trash" size={15} />
                          </button>
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          <p className="bm-field-hint" style={{ marginTop: 'var(--space-3)' }}>
            CLI：bm secret status / list / add / remove / purge / rotate / use / read。
          </p>
        </div>
      </section>
    </div>
  );
}

export function TwoFactorFeaturePage({ config, onConfigChange }: StudioFeatureProps) {
  const twoFactorEnabled = config.features?.twoFactor === true;
  const [status, setStatus] = useState<TwoFactorStatusResponse | null>(null);
  const [challenges, setChallenges] = useState<readonly TwoFactorChallengeSummary[]>([]);
  const [enrollment, setEnrollment] = useState<TwoFactorEnrollment | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [method, setMethod] = useState<'totp' | 'confirm'>('totp');
  const [code, setCode] = useState('');
  const [remember, setRemember] = useState(false);
  const [lastApproval, setLastApproval] = useState<TwoFactorApproveResponse | null>(null);
  const [testTarget, setTestTarget] = useState('release.publish:demo');

  const load = useCallback(async () => {
    try {
      const [nextStatus, nextChallenges] = await Promise.all([
        getTwoFactorStatus(),
        getTwoFactorChallenges(),
      ]);
      setStatus(nextStatus);
      setChallenges(nextChallenges.challenges);
      setError(null);
    } catch (caught) {
      setStatus(null);
      setChallenges([]);
      setError(messageOf(caught));
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const enableTwoFactor = async (): Promise<boolean> => {
    if (config.features?.twoFactor === true) return true;
    try {
      const response = await saveConfig({
        ...config,
        features: { ...(config.features ?? {}), twoFactor: true },
      });
      onConfigChange(response.config);
      if (
        response.vaultSync !== undefined &&
        (response.vaultSync.status === 'failed' || response.vaultSync.status === 'unavailable')
      ) {
        setError(response.vaultSync.message);
      }
      return true;
    } catch (caught) {
      setError(messageOf(caught));
      return false;
    }
  };

  const turnOn = async (): Promise<void> => {
    setBusy('enable');
    setError(null);
    setMessage(null);
    try {
      if (await enableTwoFactor()) {
        setMessage('双因素认证已启用（features.twoFactor=true）。');
      }
      await load();
    } finally {
      setBusy(null);
    }
  };

  const doEnroll = async (): Promise<void> => {
    if (busy !== null) return;
    setBusy('enroll');
    setError(null);
    setMessage(null);
    try {
      await enableTwoFactor();
      const response = await enrollTotp();
      setEnrollment(response.enrollment);
      setMessage('已生成新的 TOTP 种子；请立即加入验证器，种子不会再次显示。');
      await load();
    } catch (caught) {
      setError(messageOf(caught));
    } finally {
      setBusy(null);
    }
  };

  const createTestChallenge = async (event: FormEvent): Promise<void> => {
    event.preventDefault();
    if (busy !== null) return;
    const target = testTarget.trim() === '' ? 'demo' : testTarget.trim();
    setBusy('challenge');
    setError(null);
    setMessage(null);
    try {
      const response = await createTwoFactorChallenge({
        intent: { action: 'test', target },
        actionKind: 'test',
        target,
        scopeKey: `test:${target}`,
      });
      if (response.remembered && response.lease !== undefined) {
        setMessage(`同类动作命中「记住 5 分钟」授权（remembered: true），已签发一次性 lease。`);
      } else {
        setMessage(
          `已创建挑战 ${response.challenge.id}，到期 ${formatTime(response.challenge.expiresAt)}。`,
        );
        setSelectedId(response.challenge.id);
      }
      await load();
    } catch (caught) {
      setError(messageOf(caught));
    } finally {
      setBusy(null);
    }
  };

  const approveSelected = async (): Promise<void> => {
    if (busy !== null || selectedId === null) return;
    if (method === 'totp' && code.trim() === '') {
      setError('请输入验证器中的 6 位 TOTP 验证码，或切换为人工确认。');
      return;
    }
    setBusy('approve');
    setError(null);
    setMessage(null);
    try {
      const response = await approveTwoFactorChallenge(selectedId, {
        method,
        ...(method === 'totp' ? { code: code.trim() } : {}),
        ...(remember ? { remember: true } : {}),
      });
      setLastApproval(response);
      setCode('');
      setSelectedId(null);
      setMessage(
        `已批准挑战 ${response.challenge.id}，签发一次性 lease（到期 ${formatTime(response.lease.expiresAt)}）。`,
      );
      await load();
    } catch (caught) {
      setError(messageOf(caught));
      await load();
    } finally {
      setBusy(null);
    }
  };

  const denySelected = async (id: string): Promise<void> => {
    if (busy !== null) return;
    setBusy(`deny:${id}`);
    setError(null);
    try {
      await denyTwoFactorChallenge(id);
      setMessage(`已拒绝挑战 ${id}。`);
      if (selectedId === id) setSelectedId(null);
      await load();
    } catch (caught) {
      setError(messageOf(caught));
    } finally {
      setBusy(null);
    }
  };

  return (
    <div>
      <header className="bm-page-head">
        <div>
          <h1 className="bm-page-title bm-page-title--compact">双认证</h1>
          <p className="bm-lede">
            TOTP（RFC 6238）挑战与一次性 lease：lease 使用从 KEK 派生的 HMAC 密钥签名并绑定
            intentDigest、nonce 与过期时间。审批记录（谁、何时、用哪种方式）写入审计链；TOTP 错误 5
            次锁定 5 分钟，锁定期间可用人工确认兜底。
          </p>
        </div>
        <div className="bm-hero-card">
          <StatusBadge tone={twoFactorEnabled ? 'ok' : 'neutral'}>
            {twoFactorEnabled ? '双认证已启用' : '双认证未启用'}
          </StatusBadge>
          <span className="bm-hero-number" style={{ marginTop: 'var(--space-4)' }}>
            {status === null ? '—' : status.pendingChallenges}
          </span>
          <p className="bm-hero-label">个待批准挑战</p>
          <div className="bm-hero-split">
            <div className="bm-mini-stat">
              <strong>{status === null ? '—' : status.totpEnrolled ? '已登记' : '未登记'}</strong>
              <span>TOTP 种子</span>
            </div>
            <div className="bm-mini-stat">
              <strong>{status === null ? '—' : status.totpLocked ? '已锁定' : '正常'}</strong>
              <span>TOTP 状态</span>
            </div>
          </div>
        </div>
      </header>

      {!twoFactorEnabled ? (
        <div className="bm-alert bm-alert--warn">
          <Icon name="alert" size={18} />
          <p>
            <strong>双因素认证尚未启用</strong>
            当前 features.twoFactor=false：生成的快照会拒绝 secret.read，bmd 也会按 fail-closed
            处理。点击下方按钮或登记 TOTP 会自动启用。
          </p>
        </div>
      ) : null}
      {status === null && error !== null ? (
        <div className="bm-alert bm-alert--warn" style={{ marginTop: 'var(--space-3)' }}>
          <Icon name="clock" size={18} />
          <p>
            <strong>bmd 不可用</strong>
            {error}
          </p>
        </div>
      ) : null}
      {message !== null ? (
        <div className="bm-alert" style={{ marginTop: 'var(--space-3)' }}>
          <Icon name="check" size={16} />
          <p>{message}</p>
        </div>
      ) : null}
      {error !== null && status !== null ? (
        <div style={{ marginTop: 'var(--space-3)' }}>
          <InlineError>{error}</InlineError>
        </div>
      ) : null}

      <section className="bm-section" aria-labelledby="bm-2fa-status-title">
        <div className="bm-section-head">
          <div>
            <h2 className="bm-section-title" id="bm-2fa-status-title">
              2FA 状态与 TOTP
            </h2>
            <p className="bm-section-note">
              种子只加密保存在 vault.db
              的隐藏条目中；接口返回一次用于登记，不进入日志、审计或证据包。
            </p>
          </div>
          <button
            type="button"
            className="bm-button bm-button--ghost bm-button--small"
            disabled={busy !== null}
            onClick={() => void load()}
          >
            <Icon name="refresh" size={14} />
            刷新
          </button>
        </div>
        <div className="bm-panel">
          <div className="bm-inline-form" style={{ marginTop: 0 }}>
            <button
              type="button"
              className="bm-button bm-button--primary"
              disabled={busy !== null || twoFactorEnabled}
              onClick={() => void turnOn()}
            >
              {busy === 'enable' ? '保存中…' : twoFactorEnabled ? '已启用' : '启用双认证'}
            </button>
            <button
              type="button"
              className="bm-button bm-button--primary"
              disabled={busy !== null}
              onClick={() => void doEnroll()}
            >
              {busy === 'enroll' ? '生成中…' : '生成 / 重置 TOTP 种子'}
            </button>
          </div>
          {status === null ? (
            <p className="bm-field-hint" style={{ marginTop: 'var(--space-3)' }}>
              {error ?? '正在读取 2FA 状态…'}
            </p>
          ) : (
            <dl className="bm-facts" style={{ marginTop: 'var(--space-4)' }}>
              <div className="bm-fact">
                <dt>TOTP</dt>
                <dd>
                  {status.totpEnrolled ? '已登记' : '未登记'} · {status.totpDigits} 位 ·{' '}
                  {status.totpPeriodSeconds}s 周期 · SHA1
                </dd>
              </div>
              <div className="bm-fact">
                <dt>锁定状态</dt>
                <dd>
                  {status.totpLocked
                    ? `已锁定至 ${formatTime(status.lockedUntil)}（可用人工确认兜底）`
                    : '未锁定'}{' '}
                  · 连续失败 {status.totpFailures}/{status.totpMaxFailures}
                </dd>
              </div>
              <div className="bm-fact">
                <dt>挑战</dt>
                <dd>
                  待批准 {status.pendingChallenges} · 已过期 {status.expiredChallenges} · 总计{' '}
                  {status.totalChallenges} · 记住授权 {status.rememberGrants}
                </dd>
              </div>
              <div className="bm-fact">
                <dt>TTL</dt>
                <dd>
                  挑战 {status.config.challengeTtlMs}ms · 租约 {status.config.leaseTtlMs}ms ·
                  读取租约 {status.config.readLeaseTtlMs}ms · 记住 {status.config.rememberTtlMs}ms
                </dd>
              </div>
            </dl>
          )}
          {enrollment !== null ? (
            <div style={{ marginTop: 'var(--space-4)' }}>
              <div className="bm-alert bm-alert--warn">
                <Icon name="lock" size={18} />
                <div>
                  <p>
                    <strong>请立即把 TOTP 种子加入验证器（只显示一次，请勿提交到仓库）</strong>
                  </p>
                  <p>
                    账号：{enrollment.accountName} · {enrollment.digits} 位 ·{' '}
                    {enrollment.periodSeconds}s
                  </p>
                  <p>
                    <code>{enrollment.secret}</code>
                  </p>
                  <p>
                    <code>{enrollment.uri}</code>
                  </p>
                </div>
              </div>
            </div>
          ) : null}
        </div>
      </section>

      <section className="bm-section" aria-labelledby="bm-2fa-challenges-title">
        <div className="bm-section-head">
          <div>
            <h2 className="bm-section-title" id="bm-2fa-challenges-title">
              挑战与批准
            </h2>
            <p className="bm-section-note">
              挑战默认 120s 过期；过期状态在列表中明确显示，不会静默失败。批准后可勾选「记住 5
              分钟」，仅对同类动作（相同 scope）免挑战，且审计逐条记录 remembered: true。
            </p>
          </div>
        </div>
        <div className="bm-panel">
          <form className="bm-inline-form" onSubmit={createTestChallenge} aria-label="创建测试挑战">
            <div className="bm-field" style={{ flex: 1, minWidth: 240 }}>
              <label htmlFor="bm-2fa-test-target">测试动作 / 目标（scope）</label>
              <input
                id="bm-2fa-test-target"
                className="bm-input"
                value={testTarget}
                placeholder="例如 release.publish:demo"
                disabled={busy !== null}
                onChange={(event) => setTestTarget(event.target.value)}
              />
            </div>
            <button type="submit" className="bm-button bm-button--primary" disabled={busy !== null}>
              {busy === 'challenge' ? '创建中…' : '发起测试挑战'}
            </button>
          </form>
          <p className="bm-field-hint" style={{ marginTop: 'var(--space-3)' }}>
            真实的高风险动作由插件或 <code>bm.secret.read</code> 发起挑战；此处用于演示过期、
            批准、记住范围与一次性 lease。
          </p>
        </div>

        <div className="bm-panel" style={{ marginTop: 'var(--space-4)' }}>
          <div className="bm-panel-head">
            <div>
              <h2 className="bm-panel-title">挑战列表（{challenges.length}）</h2>
              <p className="bm-panel-sub">状态：待批准 / 已批准 / 已拒绝 / 已过期。</p>
            </div>
          </div>
          {challenges.length === 0 ? (
            <div className="bm-empty">还没有 2FA 挑战。</div>
          ) : (
            <div className="bm-table-wrap">
              <table className="bm-table">
                <thead>
                  <tr>
                    <th scope="col">挑战</th>
                    <th scope="col">状态</th>
                    <th scope="col">动作 / 目标</th>
                    <th scope="col">到期</th>
                    <th scope="col">操作</th>
                  </tr>
                </thead>
                <tbody>
                  {challenges.map((challenge) => (
                    <tr key={challenge.id}>
                      <td>
                        {challenge.id}
                        <br />
                        <span className="bm-field-hint">{challenge.intentDigest}</span>
                      </td>
                      <td>
                        <StatusBadge tone={challengeTone(challenge.status)}>
                          {challengeLabel(challenge.status)}
                        </StatusBadge>
                        {challenge.approvedBy === undefined ? null : (
                          <span className="bm-field-hint"> · {challenge.approvedBy}</span>
                        )}
                      </td>
                      <td>
                        {challenge.actionKind ?? 'intent'} ·{' '}
                        {challenge.target ?? challenge.scopeKey}
                      </td>
                      <td>{formatTime(challenge.expiresAt)}</td>
                      <td>
                        <div
                          className="bm-inline-form"
                          style={{ marginTop: 0, gap: 'var(--space-2)' }}
                        >
                          {challenge.status === 'pending' ? (
                            <>
                              <button
                                type="button"
                                className="bm-button bm-button--ghost bm-button--small"
                                disabled={busy !== null}
                                onClick={() => {
                                  setSelectedId(challenge.id);
                                  setCode('');
                                  setError(null);
                                }}
                              >
                                批准…
                              </button>
                              <button
                                type="button"
                                className="bm-button bm-button--ghost bm-button--small"
                                disabled={busy !== null}
                                onClick={() => void denySelected(challenge.id)}
                              >
                                拒绝
                              </button>
                            </>
                          ) : (
                            <span className="bm-field-hint">
                              {challengeLabel(challenge.status)}
                            </span>
                          )}
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>

        {selectedId !== null ? (
          <div className="bm-panel" style={{ marginTop: 'var(--space-4)' }}>
            <div className="bm-panel-head">
              <div>
                <h2 className="bm-panel-title">批准挑战 {selectedId}</h2>
                <p className="bm-panel-sub">
                  用 TOTP 验证码批准，或选择人工确认（TOTP
                  锁定时可用此兜底）。批准动作本身写入审计链。
                </p>
              </div>
            </div>
            <div className="bm-form-grid">
              <div className="bm-field">
                <label htmlFor="bm-2fa-method">批准方式</label>
                <select
                  id="bm-2fa-method"
                  className="bm-select"
                  value={method}
                  disabled={busy !== null}
                  onChange={(event) => setMethod(event.target.value as 'totp' | 'confirm')}
                >
                  <option value="totp">TOTP 验证码（totp）</option>
                  <option value="confirm">Studio 人工确认（confirm）</option>
                </select>
              </div>
              {method === 'totp' ? (
                <div className="bm-field">
                  <label htmlFor="bm-2fa-code">TOTP 验证码</label>
                  <input
                    id="bm-2fa-code"
                    className="bm-input"
                    value={code}
                    inputMode="numeric"
                    autoComplete="one-time-code"
                    placeholder="6 位数字"
                    disabled={busy !== null}
                    onChange={(event) => setCode(event.target.value)}
                  />
                </div>
              ) : null}
              <div className="bm-field bm-field--full">
                <label className="bm-checkbox">
                  <input
                    type="checkbox"
                    checked={remember}
                    disabled={busy !== null}
                    onChange={(event) => setRemember(event.target.checked)}
                  />
                  记住 5 分钟：同类动作免挑战（显式勾选，审计逐条记录 remembered: true）
                </label>
              </div>
            </div>
            <div className="bm-inline-form" style={{ marginTop: 'var(--space-3)' }}>
              <button
                type="button"
                className="bm-button bm-button--primary"
                disabled={busy !== null}
                onClick={() => void approveSelected()}
              >
                {busy === 'approve' ? '批准中…' : '批准并签发一次性 lease'}
              </button>
              <button
                type="button"
                className="bm-button bm-button--ghost"
                disabled={busy !== null}
                onClick={() => setSelectedId(null)}
              >
                取消
              </button>
            </div>
          </div>
        ) : null}

        {lastApproval !== null ? (
          <div className="bm-panel" style={{ marginTop: 'var(--space-4)' }}>
            <div className="bm-panel-head">
              <div>
                <h2 className="bm-panel-title">最近签发的 lease</h2>
                <p className="bm-panel-sub">
                  一次性、绑定 intentDigest；到期 {formatTime(lastApproval.lease.expiresAt)}。
                  不在审计/日志中记录 lease 原文。
                </p>
              </div>
            </div>
            <p className="bm-field-hint">
              <code>{lastApproval.lease.token}</code>
            </p>
          </div>
        ) : null}
      </section>
    </div>
  );
}

export const vaultFeature: StudioFeatureDefinition = {
  id: 'vault',
  title: '加密库',
  summary: 'KEK/DEK 加密条目、版本轮换、注入式使用与需 2FA 的读取式。',
  milestone: 'M5',
  dependencies: ['策略快照', '本机 bmd', '2FA'],
  Component: VaultFeaturePage,
};

export const twoFactorFeature: StudioFeatureDefinition = {
  id: 'twoFactor',
  title: '双认证',
  summary: 'TOTP 挑战与一次性 lease，绑定 intentDigest，批准动作也留证。',
  milestone: 'M5',
  dependencies: ['加密库', '本机 bmd'],
  Component: TwoFactorFeaturePage,
};
