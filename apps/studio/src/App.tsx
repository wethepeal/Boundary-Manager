import { useCallback, useEffect, useState } from 'react';
import { getAuditEvents, getConfig, getEnvironment } from './shared/api';
import { Icon, InlineError, LoadingLine } from './shared/ui';
import type { AuditEventSummary, BoundaryConfig, EnvironmentInfo } from './shared/types';
import { studioFeatures } from './features/index';
import { OverviewPage } from './pages/OverviewPage';
import { GeneratePage } from './pages/GeneratePage';
import { ArtifactsPage } from './pages/ArtifactsPage';

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function App() {
  const [tab, setTab] = useState<string>('overview');
  const [config, setConfig] = useState<BoundaryConfig | null>(null);
  const [environment, setEnvironment] = useState<EnvironmentInfo | null>(null);
  const [auditEvents, setAuditEvents] = useState<readonly AuditEventSummary[]>([]);
  const [auditError, setAuditError] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);

  const refreshAudit = useCallback(async () => {
    try {
      const response = await getAuditEvents(20);
      setAuditEvents(response.events);
      setAuditError(null);
    } catch (caught) {
      setAuditError(messageOf(caught));
    }
  }, []);

  const refreshEnvironment = useCallback(async () => {
    try {
      setEnvironment(await getEnvironment());
    } catch (caught) {
      setError(messageOf(caught));
    }
  }, []);

  const loadAll = useCallback(async () => {
    setRefreshing(true);
    setError(null);
    try {
      const [configResponse, environmentResponse, auditResponse] = await Promise.all([
        getConfig(),
        getEnvironment(),
        getAuditEvents(20),
      ]);
      setConfig(configResponse.config);
      setEnvironment(environmentResponse);
      setAuditEvents(auditResponse.events);
      setAuditError(null);
    } catch (caught) {
      setError(messageOf(caught));
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, []);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  const handleConfigChange = useCallback((next: BoundaryConfig) => {
    setConfig(next);
  }, []);

  const handleRefresh = useCallback(async () => {
    setRefreshing(true);
    setError(null);
    try {
      const [environmentResponse] = await Promise.all([getEnvironment(), refreshAudit()]);
      setEnvironment(environmentResponse);
    } catch (caught) {
      setError(messageOf(caught));
    } finally {
      setRefreshing(false);
    }
  }, [refreshAudit]);

  const activeFeature = studioFeatures.find((feature) => feature.id === tab);
  const navItems = [
    { id: 'overview', label: '总览', hint: '环境 · 开关 · 最近判定', icon: 'overview' as const },
    ...studioFeatures.map((feature) => ({
      id: feature.id,
      label: feature.title,
      hint: feature.milestone,
      icon: 'tree' as const,
    })),
    { id: 'generate', label: '生成', hint: '产物选项与打包', icon: 'generate' as const },
    {
      id: 'artifacts',
      label: '产物与证据',
      hint: '校验和 · 安装 · 导出',
      icon: 'artifacts' as const,
    },
  ];

  return (
    <div className="bm-app">
      <aside className="bm-rail">
        <div className="bm-brand">
          <span className="bm-brand-mark" aria-hidden="true">
            <Icon name="shield" size={22} />
          </span>
          <div>
            <p className="bm-brand-title">Boundary Manager</p>
            <p className="bm-brand-sub">本地边界工作台</p>
          </div>
        </div>
        <nav className="bm-nav" aria-label="主导航">
          {navItems.map((item) => (
            <button
              type="button"
              key={item.id}
              className={`bm-nav-item${tab === item.id ? ' is-active' : ''}`}
              aria-current={tab === item.id ? 'page' : undefined}
              onClick={() => setTab(item.id)}
            >
              <Icon name={item.icon} size={18} />
              <span className="bm-nav-text">
                <span className="bm-nav-label">{item.label}</span>
                <span className="bm-nav-hint">{item.hint}</span>
              </span>
            </button>
          ))}
        </nav>
        <div className="bm-rail-foot">
          <p>
            <strong>防护模式：软约束 · 可审计</strong>
          </p>
          <p>仅绑定 127.0.0.1，不向远端发送数据。</p>
          <p>当前配置档案：{config?.profile ?? 'work'}</p>
        </div>
      </aside>

      <main className="bm-main">
        <div className="bm-main-inner">
          {error !== null ? (
            <div style={{ marginBottom: 'var(--space-4)' }}>
              <InlineError>
                {error}{' '}
                <button
                  type="button"
                  className="bm-button bm-button--ghost bm-button--small"
                  onClick={() => void loadAll()}
                >
                  重试
                </button>
              </InlineError>
            </div>
          ) : null}

          {loading ? (
            <div>
              <h1 className="bm-page-title bm-page-title--compact">正在打开工作台…</h1>
              <LoadingLine>读取配置、环境与本机审计事件</LoadingLine>
            </div>
          ) : config === null ? (
            <div className="bm-panel">
              <h1 className="bm-panel-title">无法读取 Studio 配置</h1>
              <p className="bm-panel-sub">
                请确认 Studio 本机服务正在运行，并且当前目录可读写 boundary.config.yaml。
              </p>
            </div>
          ) : tab === 'overview' ? (
            <OverviewPage
              config={config}
              environment={environment}
              auditEvents={auditEvents}
              auditError={auditError}
              onConfigChange={handleConfigChange}
              onRefresh={handleRefresh}
              refreshing={refreshing}
            />
          ) : activeFeature !== undefined ? (
            <activeFeature.Component
              config={config}
              onConfigChange={handleConfigChange}
              refreshEnvironment={refreshEnvironment}
            />
          ) : tab === 'generate' ? (
            <GeneratePage
              config={config}
              environment={environment}
              onConfigChange={handleConfigChange}
              onGenerated={() => {
                void refreshAudit();
                void refreshEnvironment();
              }}
              onOpenArtifacts={() => setTab('artifacts')}
            />
          ) : (
            <ArtifactsPage environment={environment} onOpenGenerate={() => setTab('generate')} />
          )}
        </div>
      </main>
    </div>
  );
}
