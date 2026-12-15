import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type FormEvent,
  type ReactNode,
} from 'react';
import {
  StudioApiError,
  addAllowlist,
  deleteAllowlist,
  deleteRule,
  getRoots,
  listDirectory,
  parseDirectoryInput,
  resolveDirectory,
  upsertRule,
} from '../../shared/api';
import {
  effectiveRuleForPath,
  flattenRules,
  levelLabel,
  normalizePathKey,
} from '../../shared/guard-model';
import { Icon, InlineError, LoadingLine, StatusBadge } from '../../shared/ui';
import type { StudioFeatureDefinition, StudioFeatureProps } from '../../shared/studio-feature';
import type { BoundaryConfig } from '../../shared/types';

interface TreeNodeData {
  readonly path: string;
  readonly name: string;
}

function errorMessage(error: unknown): string {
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

const LEVEL_BITS: ReadonlyArray<{
  readonly mask: number;
  readonly label: string;
  readonly name: string;
}> = [
  { mask: 4, label: 'r', name: '读取' },
  { mask: 2, label: 'w', name: '写入' },
  { mask: 1, label: 'e', name: '执行' },
];

export function GuardFeaturePage({
  config,
  onConfigChange,
  refreshEnvironment,
}: StudioFeatureProps) {
  const [roots, setRoots] = useState<readonly TreeNodeData[] | null>(null);
  const [rootsError, setRootsError] = useState<string | null>(null);
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(new Set());
  const [childrenByPath, setChildrenByPath] = useState<
    ReadonlyMap<string, readonly TreeNodeData[]>
  >(new Map());
  const [loadingPaths, setLoadingPaths] = useState<ReadonlySet<string>>(new Set());
  const [nodeErrors, setNodeErrors] = useState<ReadonlyMap<string, string>>(new Map());
  const [selectedPath, setSelectedPath] = useState<string | null>(null);
  const [pathInput, setPathInput] = useState('');
  const [pathBusy, setPathBusy] = useState(false);
  const [pathError, setPathError] = useState<string | null>(null);
  const selectedNodeRef = useRef<HTMLDivElement | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [localError, setLocalError] = useState<string | null>(null);
  const [exePath, setExePath] = useState('');
  const [pendingShell, setPendingShell] = useState<string | null>(null);
  const [shellAck, setShellAck] = useState(false);
  const [allowlistBusy, setAllowlistBusy] = useState(false);
  const [allowlistError, setAllowlistError] = useState<string | null>(null);
  const [allowlistMessage, setAllowlistMessage] = useState<string | null>(null);

  const loadRoots = useCallback(async () => {
    setRootsError(null);
    try {
      const response = await getRoots();
      setRoots(response.roots.map((root) => ({ path: root.path, name: root.label })));
    } catch (error) {
      setRootsError(errorMessage(error));
    }
  }, []);

  useEffect(() => {
    void loadRoots();
  }, [loadRoots]);

  useEffect(() => {
    if (selectedPath === null) return;
    selectedNodeRef.current?.scrollIntoView({ block: 'center' });
  }, [selectedPath, expanded, childrenByPath]);

  const loadChildren = useCallback(async (path: string) => {
    setLoadingPaths((previous) => new Set(previous).add(path));
    setNodeErrors((previous) => {
      if (!previous.has(path)) return previous;
      const next = new Map(previous);
      next.delete(path);
      return next;
    });
    try {
      const response = await listDirectory(path);
      setChildrenByPath((previous) => {
        const next = new Map(previous);
        next.set(
          path,
          response.entries.map((entry) => ({ path: entry.path, name: entry.name })),
        );
        return next;
      });
    } catch (error) {
      setNodeErrors((previous) => new Map(previous).set(path, errorMessage(error)));
    } finally {
      setLoadingPaths((previous) => {
        const next = new Set(previous);
        next.delete(path);
        return next;
      });
    }
  }, []);

  const toggleNode = useCallback(
    (path: string) => {
      setExpanded((previous) => {
        const next = new Set(previous);
        if (next.has(path)) {
          next.delete(path);
        } else {
          next.add(path);
          if (!childrenByPath.has(path) && !loadingPaths.has(path)) void loadChildren(path);
        }
        return next;
      });
    },
    [childrenByPath, loadingPaths, loadChildren],
  );

  const changeLevel = useCallback(
    async (path: string, level: number) => {
      if (busy !== null) return;
      setBusy(path);
      setLocalError(null);
      try {
        const response = await upsertRule({ path, level });
        onConfigChange(response.config);
      } catch (error) {
        setLocalError(errorMessage(error));
      } finally {
        setBusy(null);
      }
    },
    [busy, onConfigChange],
  );

  const restoreInheritance = useCallback(
    async (path: string) => {
      if (busy !== null) return;
      setBusy(path);
      setLocalError(null);
      try {
        const response = await deleteRule({ path });
        onConfigChange(response.config);
      } catch (error) {
        setLocalError(errorMessage(error));
      } finally {
        setBusy(null);
      }
    },
    [busy, onConfigChange],
  );

  const locateDirectory = useCallback(
    async (input: string) => {
      if (pathBusy) return;
      const parsed = parseDirectoryInput(input);
      if (!parsed.ok) {
        setPathError(parsed.message);
        return;
      }
      setPathBusy(true);
      setPathError(null);
      try {
        const resolved = await resolveDirectory(parsed.path);
        const ancestors = resolved.ancestors;
        if (ancestors.length === 0) {
          throw new Error('服务端未返回目录层级，无法定位该路径。');
        }
        const rootPath = ancestors[0] ?? '';
        const knownRoot = (roots ?? []).find(
          (root) => normalizePathKey(root.path) === normalizePathKey(rootPath),
        );
        const rootNeedsAdd = knownRoot === undefined;
        let currentPath = knownRoot?.path ?? rootPath;
        const loadedEntries = new Map<string, readonly TreeNodeData[]>();
        const chainPaths = [currentPath];

        for (const expectedPath of ancestors.slice(1)) {
          const listing = await listDirectory(currentPath);
          const entries = listing.entries.map((entry) => ({
            path: entry.path,
            name: entry.name,
          }));
          loadedEntries.set(currentPath, entries);
          const expectedKey = normalizePathKey(expectedPath);
          const child = entries.find((entry) => normalizePathKey(entry.path) === expectedKey);
          if (child === undefined) {
            throw new Error(`无法在目录树中展开到该目录：${expectedPath}`);
          }
          currentPath = child.path;
          chainPaths.push(currentPath);
        }

        const targetListing = await listDirectory(currentPath);
        loadedEntries.set(
          currentPath,
          targetListing.entries.map((entry) => ({ path: entry.path, name: entry.name })),
        );

        setChildrenByPath((previous) => {
          const next = new Map(previous);
          for (const [path, entries] of loadedEntries) next.set(path, entries);
          return next;
        });
        setNodeErrors((previous) => {
          if (previous.size === 0) return previous;
          const next = new Map(previous);
          for (const path of chainPaths) next.delete(path);
          return next;
        });
        setExpanded((previous) => {
          const next = new Set(previous);
          for (const path of chainPaths) next.add(path);
          return next;
        });
        if (rootNeedsAdd) {
          setRoots((previous) => {
            const list = previous ?? [];
            if (list.some((root) => normalizePathKey(root.path) === normalizePathKey(rootPath))) {
              return previous;
            }
            return [...list, { path: rootPath, name: rootPath }];
          });
        }
        setSelectedPath(currentPath);
        setPathInput(currentPath);
      } catch (error) {
        setPathError(errorMessage(error));
      } finally {
        setPathBusy(false);
      }
    },
    [pathBusy, roots],
  );

  const rules = useMemo(() => flattenRules(config), [config]);
  const selectedRule =
    selectedPath === null ? undefined : effectiveRuleForPath(config, selectedPath);
  const selectedExplicit = selectedRule?.explicit === true;
  const shellEntries = (config.guard.execAllowlist ?? []).filter((entry) => entry.isShell === true);

  const submitAllowlist = useCallback(
    async (confirmShell: boolean) => {
      const target = (pendingShell ?? exePath).trim();
      if (target === '') {
        setAllowlistError('请输入可执行文件的绝对路径。');
        return;
      }
      setAllowlistBusy(true);
      setAllowlistError(null);
      setAllowlistMessage(null);
      try {
        const response = await addAllowlist({
          exePath: target,
          ...(confirmShell ? { confirmShell: true } : {}),
        });
        onConfigChange(response.config);
        setExePath('');
        setPendingShell(null);
        setShellAck(false);
        setAllowlistMessage('已登记到 ExecAllowlist，并写入一条 admin 审计事件。');
      } catch (error) {
        if (error instanceof StudioApiError && error.code === 'BM_SHELL_CONFIRM_REQUIRED') {
          setPendingShell(target);
          setShellAck(false);
        } else {
          setAllowlistError(errorMessage(error));
        }
      } finally {
        setAllowlistBusy(false);
      }
    },
    [exePath, onConfigChange, pendingShell],
  );

  const removeAllowlistEntry = useCallback(
    async (path: string) => {
      setAllowlistBusy(true);
      setAllowlistError(null);
      setAllowlistMessage(null);
      try {
        const response = await deleteAllowlist({ exePath: path });
        onConfigChange(response.config);
        setAllowlistMessage('已从 ExecAllowlist 移除，并写入 admin 审计事件。');
      } catch (error) {
        setAllowlistError(errorMessage(error));
      } finally {
        setAllowlistBusy(false);
      }
    },
    [onConfigChange],
  );

  const renderNode = (node: TreeNodeData, depth: number): ReactNode => {
    const isExpanded = expanded.has(node.path);
    const isSelected = selectedPath === node.path;
    const effective = effectiveRuleForPath(config, node.path);
    const children = childrenByPath.get(node.path);
    const isLoading = loadingPaths.has(node.path);
    const nodeError = nodeErrors.get(node.path);
    return (
      <div className="bm-tree-node" key={node.path} role="treeitem" aria-expanded={isExpanded}>
        <div
          className={`bm-tree-row${isSelected ? ' is-selected' : ''}`}
          ref={isSelected ? selectedNodeRef : undefined}
          style={{ paddingLeft: `${depth * 14 + 4}px` }}
        >
          <button
            type="button"
            className={`bm-tree-toggle${isExpanded ? ' is-open' : ''}`}
            aria-label={`${isExpanded ? '折叠' : '展开'} ${node.path}`}
            onClick={() => toggleNode(node.path)}
          >
            <Icon name="chevron" size={14} />
          </button>
          <button
            type="button"
            className="bm-tree-name"
            title={node.path}
            onClick={() => setSelectedPath(node.path)}
          >
            <Icon name="folder" size={15} />
            <span>{node.name}</span>
          </button>
          <span
            className="bm-tree-level"
            title={effective.explicit ? '该路径有显式规则或例外' : '继承父级 / 默认策略'}
          >
            {levelLabel(effective.level)}
          </span>
          <span className="bm-tree-bits">
            {LEVEL_BITS.map((bit) => {
              const checked = (effective.level & bit.mask) !== 0;
              return (
                <label className="bm-bit" key={bit.mask} title={`${bit.name}（${bit.label}）`}>
                  <input
                    type="checkbox"
                    checked={checked}
                    disabled={busy !== null}
                    aria-label={`${node.path} ${bit.name}`}
                    onChange={() =>
                      void changeLevel(
                        node.path,
                        checked ? effective.level & ~bit.mask : effective.level | bit.mask,
                      )
                    }
                  />
                  <span>{bit.label}</span>
                </label>
              );
            })}
          </span>
        </div>
        {isExpanded ? (
          <div className="bm-tree-children">
            {isLoading ? <div className="bm-tree-note">正在读取目录…</div> : null}
            {nodeError !== undefined ? (
              <div className="bm-tree-note bm-tone-danger">{nodeError}</div>
            ) : null}
            {children !== undefined && children.length === 0 && !isLoading ? (
              <div className="bm-tree-note">没有子目录</div>
            ) : null}
            {children?.map((child) => renderNode(child, depth + 1))}
          </div>
        ) : null}
      </div>
    );
  };

  return (
    <div>
      <header className="bm-page-head">
        <div>
          <h1 className="bm-page-title bm-page-title--compact">守卫目录</h1>
          <p className="bm-lede">
            从卷到子目录逐级设置 r / w / e 三个权限位，组合成 0–7
            级。未显式设置的子目录继承最近祖先规则；在子目录改动权限即为更具体的例外规则，按最长前缀覆盖父级。
          </p>
        </div>
        <div className="bm-hero-card">
          <span className="bm-hero-number">{rules.length}</span>
          <p className="bm-hero-label">条显式规则（含例外）</p>
          <div className="bm-hero-split">
            <div className="bm-mini-stat">
              <strong>{(config.guard.execAllowlist ?? []).length}</strong>
              <span>ExecAllowlist 条目</span>
            </div>
            <div className="bm-mini-stat">
              <strong>{shellEntries.length}</strong>
              <span>已确认的 shell / 运行时</span>
            </div>
          </div>
        </div>
      </header>

      {localError !== null ? <InlineError>{localError}</InlineError> : null}

      <div className="bm-guard-layout">
        <section className="bm-panel" aria-label="目录树">
          <div className="bm-panel-head">
            <div>
              <h2 className="bm-panel-title">目录树</h2>
              <p className="bm-panel-sub">
                每行末尾的 r / w / e 勾选框直接保存规则；等价的数字级别会显示在边上。
              </p>
            </div>
            <button
              type="button"
              className="bm-button bm-button--ghost bm-button--small"
              onClick={() => {
                setChildrenByPath(new Map());
                setExpanded(new Set());
                setNodeErrors(new Map());
                setSelectedPath(null);
                setPathInput('');
                setPathError(null);
                setLocalError(null);
                void loadRoots();
                void refreshEnvironment();
              }}
            >
              <Icon name="refresh" size={14} />
              刷新
            </button>
          </div>
          <form
            className="bm-inline-form"
            style={{ marginTop: 0, marginBottom: 'var(--space-3)' }}
            aria-label="路径直达"
            onSubmit={(event: FormEvent) => {
              event.preventDefault();
              void locateDirectory(pathInput);
            }}
          >
            <div className="bm-field">
              <label htmlFor="bm-guard-directory-path">路径直达</label>
              <input
                id="bm-guard-directory-path"
                className="bm-input"
                value={pathInput}
                placeholder="输入或粘贴绝对目录路径，例如 C:\Users\name\project"
                autoComplete="off"
                spellCheck={false}
                disabled={pathBusy}
                aria-invalid={pathError !== null}
                aria-describedby="bm-guard-current-path"
                onChange={(event) => {
                  setPathInput(event.target.value);
                  if (pathError !== null) setPathError(null);
                }}
              />
            </div>
            <button type="submit" className="bm-button bm-button--primary" disabled={pathBusy}>
              {pathBusy ? '定位中…' : '定位'}
            </button>
          </form>
          {pathBusy ? (
            <p
              className="bm-field-hint"
              role="status"
              aria-live="polite"
              style={{ marginTop: 'var(--space-2)' }}
            >
              正在定位目录…
            </p>
          ) : null}
          {pathError !== null ? <InlineError>{pathError}</InlineError> : null}
          <p
            className="bm-field-hint"
            id="bm-guard-current-path"
            style={{ marginTop: 'var(--space-2)' }}
          >
            当前路径：{selectedPath ?? '尚未选择目录'}
          </p>
          {rootsError !== null ? <InlineError>{rootsError}</InlineError> : null}
          {roots === null && rootsError === null ? (
            <LoadingLine>正在读取磁盘卷…</LoadingLine>
          ) : null}
          {roots !== null && roots.length === 0 ? (
            <div className="bm-empty">未发现可浏览的目录。</div>
          ) : null}
          <div className="bm-tree" role="tree" aria-label="文件系统目录">
            {roots?.map((root) => renderNode(root, 0))}
          </div>
        </section>

        <div className="bm-guard-side">
          <section className="bm-panel">
            <h2 className="bm-panel-title">选中目录</h2>
            {selectedPath === null ? (
              <p className="bm-panel-sub">在左侧目录树中点选一个目录来查看继承级别并设置权限。</p>
            ) : (
              <>
                <p className="bm-path">{selectedPath}</p>
                <div
                  className="bm-inline-form"
                  style={{ alignItems: 'center', marginTop: 'var(--space-3)' }}
                >
                  <StatusBadge tone={selectedExplicit ? 'info' : 'neutral'}>
                    {selectedExplicit
                      ? selectedRule?.rule?.exception
                        ? '显式例外'
                        : '显式规则'
                      : '继承父级 / 默认'}
                  </StatusBadge>
                  <span className="bm-code">
                    {selectedRule?.level ?? 0} 级（{levelLabel(selectedRule?.level ?? 0)}）
                  </span>
                </div>
                <div className="bm-level-editor" role="group" aria-label="选中目录权限">
                  {LEVEL_BITS.map((bit) => {
                    const level = selectedRule?.level ?? 0;
                    return (
                      <label className="bm-level-option" key={bit.mask}>
                        <input
                          type="checkbox"
                          checked={(level & bit.mask) !== 0}
                          disabled={busy !== null}
                          onChange={() =>
                            void changeLevel(
                              selectedPath,
                              (level & bit.mask) !== 0 ? level & ~bit.mask : level | bit.mask,
                            )
                          }
                        />
                        {bit.name}（{bit.label}）
                      </label>
                    );
                  })}
                </div>
                <p className="bm-field-hint" style={{ marginTop: 'var(--space-3)' }}>
                  目录的读取包含列目录与读文件内容；执行位只允许运行 ExecAllowlist
                  中登记的程序，未登记的程序会请求人工批准。
                </p>
                {selectedExplicit ? (
                  <button
                    type="button"
                    className="bm-button bm-button--ghost bm-button--small"
                    style={{ marginTop: 'var(--space-3)' }}
                    disabled={busy !== null}
                    onClick={() => void restoreInheritance(selectedPath)}
                  >
                    恢复继承（移除该路径的显式设置）
                  </button>
                ) : null}
              </>
            )}
          </section>

          <section className="bm-panel">
            <div className="bm-panel-head">
              <div>
                <h2 className="bm-panel-title">显式规则与例外</h2>
                <p className="bm-panel-sub">子目录改动会生成更具体的规则，等同于最长前缀例外。</p>
              </div>
            </div>
            {rules.length === 0 ? (
              <div className="bm-empty">还没有规则。默认策略为未命中放行。</div>
            ) : (
              <ul className="bm-rule-list">
                {rules.map((rule) => (
                  <li className="bm-rule-item" key={rule.id}>
                    <div className="bm-rule-main">
                      <p className="bm-rule-path">{rule.path}</p>
                      <p className="bm-rule-meta">
                        {rule.level} 级 · {levelLabel(rule.level)}
                        {rule.exception ? ' · 子路径例外' : ''}
                        {rule.note === undefined ? '' : ` · ${rule.note}`}
                      </p>
                    </div>
                    <button
                      type="button"
                      className="bm-button bm-button--ghost bm-button--small"
                      title={`删除 ${rule.path} 的规则`}
                      aria-label={`删除 ${rule.path} 的规则`}
                      disabled={busy !== null}
                      onClick={() => void restoreInheritance(rule.path)}
                    >
                      <Icon name="trash" size={15} />
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </section>

          <section className="bm-panel" aria-label="ExecAllowlist">
            <div className="bm-panel-head">
              <div>
                <h2 className="bm-panel-title">ExecAllowlist</h2>
                <p className="bm-panel-sub">
                  DEC-6：e 位只认登记的程序；登记 shell / 脚本运行时等价于放开任意执行。
                </p>
              </div>
            </div>
            {shellEntries.length > 0 ? (
              <div className="bm-alert bm-alert--warn">
                <Icon name="alert" size={16} />
                <p>
                  <strong>当前已放开任意执行入口</strong>
                  已有 shell / 运行时条目。插件会在证据包 declaration.json 与 summary.md
                  中显式标出，请确保有审计与人工审批兜底。
                </p>
              </div>
            ) : null}
            {allowlistError !== null ? <InlineError>{allowlistError}</InlineError> : null}
            {allowlistMessage !== null ? (
              <div className="bm-alert">
                <Icon name="check" size={16} />
                <p>{allowlistMessage}</p>
              </div>
            ) : null}
            {(config.guard.execAllowlist ?? []).length === 0 ? (
              <div className="bm-empty" style={{ marginTop: 'var(--space-3)' }}>
                登记表为空。所有执行动作都会进入人工批准分支（或按规则被拒绝）。
              </div>
            ) : (
              <ul className="bm-allowlist-list" style={{ marginTop: 'var(--space-3)' }}>
                {(config.guard.execAllowlist ?? []).map((entry) => (
                  <li className="bm-allowlist-item" key={entry.id ?? entry.exePath}>
                    <div className="bm-rule-main">
                      <p className="bm-rule-path">{entry.exePath}</p>
                      <p className="bm-rule-meta">
                        {entry.isShell === true ? 'isShell=true（任意执行入口）' : '普通可执行文件'}
                        {entry.authorizedBy === undefined ? '' : ` · 由 ${entry.authorizedBy} 确认`}
                      </p>
                    </div>
                    <button
                      type="button"
                      className="bm-button bm-button--ghost bm-button--small"
                      title={`移除 ${entry.exePath}`}
                      aria-label={`移除 ${entry.exePath}`}
                      disabled={allowlistBusy}
                      onClick={() => void removeAllowlistEntry(entry.exePath)}
                    >
                      <Icon name="trash" size={15} />
                    </button>
                  </li>
                ))}
              </ul>
            )}
            <form
              className="bm-inline-form"
              onSubmit={(event: FormEvent) => {
                event.preventDefault();
                void submitAllowlist(false);
              }}
            >
              <div className="bm-field">
                <label htmlFor="bm-allowlist-exe">可执行文件绝对路径</label>
                <input
                  id="bm-allowlist-exe"
                  className="bm-input"
                  value={exePath}
                  placeholder="例如 C:\Tools\build.exe"
                  onChange={(event) => {
                    setExePath(event.target.value);
                    setPendingShell(null);
                    setShellAck(false);
                  }}
                />
              </div>
              <button
                type="submit"
                className="bm-button bm-button--primary"
                disabled={allowlistBusy}
              >
                {allowlistBusy ? '登记中…' : '加入登记表'}
              </button>
            </form>
            {pendingShell !== null ? (
              <div className="bm-alert bm-alert--warn" style={{ marginTop: 'var(--space-3)' }}>
                <Icon name="lock" size={16} />
                <div>
                  <strong>需要二次确认</strong>
                  <p>
                    检测到 {pendingShell} 是 shell 或脚本运行时。登记后 AI
                    可以通过它执行任意命令。确认后才会写入配置与 admin 审计。
                  </p>
                  <label className="bm-checkbox" style={{ marginTop: 'var(--space-2)' }}>
                    <input
                      type="checkbox"
                      checked={shellAck}
                      onChange={(event) => setShellAck(event.target.checked)}
                    />
                    我确认该条目等价于放开任意执行
                  </label>
                  <div
                    style={{ display: 'flex', gap: 'var(--space-2)', marginTop: 'var(--space-3)' }}
                  >
                    <button
                      type="button"
                      className="bm-button bm-button--danger bm-button--small"
                      disabled={!shellAck || allowlistBusy}
                      onClick={() => void submitAllowlist(true)}
                    >
                      确认并登记
                    </button>
                    <button
                      type="button"
                      className="bm-button bm-button--ghost bm-button--small"
                      onClick={() => {
                        setPendingShell(null);
                        setShellAck(false);
                      }}
                    >
                      取消
                    </button>
                  </div>
                </div>
              </div>
            ) : null}
          </section>
        </div>
      </div>
    </div>
  );
}

export const guardFeature: StudioFeatureDefinition = {
  id: 'guard',
  title: '守卫目录',
  summary: '守卫目录树、0–7 级 r/w/e 与 ExecAllowlist。',
  milestone: 'M2',
  dependencies: ['策略快照', '本机 bmd 审计'],
  Component: GuardFeaturePage,
};
