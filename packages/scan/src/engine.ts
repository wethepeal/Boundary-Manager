import { createHash } from 'node:crypto';
import { existsSync, readFileSync, readdirSync, statSync, type Dirent } from 'node:fs';
import { basename, join, relative, resolve, sep } from 'node:path';
import { normalizeScanPolicy, ScanConfigError } from './config.js';
import { compileGlobMatcher, type PathMatcher } from './glob.js';
import { detectEntropyInLine, type Span } from './entropy.js';
import { createDefaultGitRunner, type GitCommandRunner } from './git-runner.js';
import { compileScanRules } from './rules.js';
import { looksLikePlaceholder } from './placeholder.js';
import {
  SCAN_LEVEL_RANK,
  SCAN_LEVELS,
  SCAN_REPORT_FORMAT_VERSION,
  SCAN_RULES_VERSION,
  SCAN_TOOL_NAME,
  SCAN_TOOL_VERSION,
  type ResolvedScanPolicy,
  type ScanCategory,
  type ScanContext,
  type ScanExclusion,
  type ScanFinding,
  type ScanGitSummary,
  type ScanHistoryInfo,
  type ScanLevel,
  type ScanLlmReviewPayload,
  type ScanLlmReviewer,
  type ScanLocation,
  type ScanPolicyConfig,
  type ScanProgress,
  type ScanPushedStatus,
  type ScanReport,
  type ScanSkipped,
  type ScanSummary,
} from './types.js';

export class ScanError extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.name = 'ScanError';
    this.code = code;
  }
}

export interface ScanProjectOptions {
  readonly root: string;
  readonly config?: ScanPolicyConfig;
  readonly showSecrets?: boolean;
  readonly signal?: AbortSignal;
  readonly onProgress?: (progress: ScanProgress) => void;
  readonly gitRunner?: GitCommandRunner;
  readonly now?: () => Date;
  readonly llmReviewer?: ScanLlmReviewer;
  readonly maxLocationsPerFinding?: number;
  readonly maxCommitsPerFinding?: number;
}

const DEFAULT_MAX_LOCATIONS = 50;
const DEFAULT_MAX_COMMITS = 20;
const PROGRESS_LINE_INTERVAL = 4096;

const BUILTIN_IGNORED_DIRS: ReadonlySet<string> = new Set([
  '.git',
  'node_modules',
  'dist',
  'build',
  'out',
  'coverage',
  '.local',
  '.pnpm-store',
  'artifacts',
  '.next',
  '.nuxt',
  '.venv',
  '__pycache__',
  '.cache',
  '.turbo',
]);

const BUILTIN_IGNORE_REASON = '默认忽略：依赖 / 构建产物 / 版本库元数据目录';

const TEST_PATH_PATTERN =
  /(?:^|\/)(?:tests?|__tests__|spec|specs|fixtures?|mocks?|testdata)(?:\/|$)|\.(?:test|spec)\.[A-Za-z0-9]+$/i;
const EXAMPLE_PATH_PATTERN =
  /(?:^|\/)(?:examples?|samples?|demos?|docs?|documentation)(?:\/|$)|\.(?:md|markdown|rst|txt|adoc)$/i;
const PRODUCTION_EXT_PATTERN =
  /\.(?:ts|tsx|js|jsx|mjs|cjs|py|go|java|rb|php|cs|rs|kt|kts|swift|cc|cpp|c|h|hpp|sh|ps1|bat|env|yaml|yml|json|toml|ini|conf|cfg|properties|xml|tf|tfvars)$/i;

const COMMENT_LINE_PATTERNS: readonly RegExp[] = [
  /^\s*\/\//,
  /^\s*\/\*/,
  /^\s*\*/,
  /^\s*#/,
  /^\s*<!--/,
  /^\s*--(?:\s|$)/,
  /^\s*;/,
];

const GIT_OBJECT_LINE = /^([0-9a-fA-F]{40}|[0-9a-fA-F]{64})(?:\s+(.*))?$/;

function isAborted(signal: AbortSignal | undefined): boolean {
  return signal?.aborted === true;
}

export interface GitScanExtras {
  readonly requested: boolean;
  readonly available: boolean;
  readonly reason?: string;
  readonly objectsListed?: number;
  readonly blobsTotal?: number;
  readonly blobsScanned?: number;
  readonly blobsSkipped?: number;
  readonly binarySkipped?: number;
  readonly tooLargeSkipped?: number;
  readonly headAvailable?: boolean;
  readonly remoteRefs?: boolean;
  readonly note?: string;
}

interface CollectedFile {
  readonly rel: string;
  readonly abs: string;
  readonly size: number;
}

interface MutableFinding {
  readonly fingerprint: string;
  readonly ruleId: string;
  readonly ruleName: string;
  readonly category: ScanCategory;
  level: ScanLevel;
  readonly baseLevel: ScanLevel;
  readonly title: string;
  readonly description: string;
  context: ScanContext;
  readonly locations: ScanLocation[];
  readonly locationKeys: Set<string>;
  locationsTruncated: boolean;
  occurrenceCount: number;
  readonly remediation: string;
  value?: string;
  history?: ScanHistoryInfo;
}

function sha256Fingerprint(ruleId: string, value: string): string {
  return createHash('sha256').update(`${ruleId}\n${value}`, 'utf8').digest('hex').slice(0, 16);
}

function clampLevel(base: ScanLevel, delta: number): ScanLevel {
  const index = Math.max(0, Math.min(SCAN_LEVELS.length - 1, SCAN_LEVEL_RANK[base] + delta));
  return SCAN_LEVELS[index] as ScanLevel;
}

function relativePathOf(root: string, absolutePath: string): string {
  const rel = relative(root, absolutePath);
  if (rel === '') return basename(absolutePath);
  return rel.split(sep).join('/');
}

function classifyPathContext(relPath: string): ScanContext {
  if (TEST_PATH_PATTERN.test(relPath)) return 'test';
  if (EXAMPLE_PATH_PATTERN.test(relPath)) return 'example';
  if (PRODUCTION_EXT_PATTERN.test(relPath)) return 'production';
  return 'other';
}

function isCommentLine(line: string): boolean {
  for (const pattern of COMMENT_LINE_PATTERNS) {
    if (pattern.test(line)) return true;
  }
  return false;
}

function contextLevel(
  base: ScanLevel,
  pathContext: ScanContext,
  lineComment: boolean,
): { level: ScanLevel; context: ScanContext } {
  if (pathContext === 'test' || pathContext === 'example') {
    return { level: clampLevel(base, -1), context: pathContext };
  }
  if (lineComment) {
    return { level: clampLevel(base, -1), context: 'comment' };
  }
  if (pathContext === 'production') {
    return { level: clampLevel(base, 1), context: 'production' };
  }
  return { level: base, context: 'other' };
}

function emptyProgress(phase: ScanProgress['phase']): ScanProgress {
  return {
    phase,
    filesScanned: 0,
    filesTotal: 0,
    linesScanned: 0,
    bytesScanned: 0,
    gitObjectsScanned: 0,
  };
}

class FindingStore {
  private readonly findings = new Map<string, MutableFinding>();
  private readonly showSecrets: boolean;
  private readonly maxLocations: number;

  constructor(showSecrets: boolean, maxLocations: number) {
    this.showSecrets = showSecrets;
    this.maxLocations = maxLocations;
  }

  add(input: {
    readonly ruleId: string;
    readonly ruleName: string;
    readonly category: ScanCategory;
    readonly baseLevel: ScanLevel;
    readonly level: ScanLevel;
    readonly context: ScanContext;
    readonly title: string;
    readonly description: string;
    readonly remediation: string;
    readonly material: string;
    readonly value?: string;
    readonly location: ScanLocation;
  }): void {
    const fingerprint = sha256Fingerprint(input.ruleId, input.material);
    const existing = this.findings.get(`${input.ruleId}:${fingerprint}`);
    if (existing === undefined) {
      const finding: MutableFinding = {
        fingerprint,
        ruleId: input.ruleId,
        ruleName: input.ruleName,
        category: input.category,
        level: input.level,
        baseLevel: input.baseLevel,
        title: input.title,
        description: input.description,
        context: input.context,
        locations: [],
        locationKeys: new Set(),
        locationsTruncated: false,
        occurrenceCount: 0,
        remediation: input.remediation,
        ...(this.showSecrets && input.value !== undefined ? { value: input.value } : {}),
      };
      this.pushLocation(finding, input.location);
      finding.occurrenceCount = 1;
      this.findings.set(`${input.ruleId}:${fingerprint}`, finding);
      return;
    }
    if (SCAN_LEVEL_RANK[input.level] > SCAN_LEVEL_RANK[existing.level]) {
      existing.level = input.level;
      existing.context = input.context;
    }
    this.pushLocation(existing, input.location);
    existing.occurrenceCount += 1;
  }

  private pushLocation(finding: MutableFinding, location: ScanLocation): void {
    const key = `${location.source}|${location.file}|${location.line}|${location.column}|${location.blob ?? ''}`;
    if (finding.locationKeys.has(key)) return;
    finding.locationKeys.add(key);
    if (finding.locations.length >= this.maxLocations) {
      finding.locationsTruncated = true;
      return;
    }
    finding.locations.push(location);
  }

  all(): MutableFinding[] {
    return [...this.findings.values()];
  }
}

interface ScanState {
  readonly policy: ResolvedScanPolicy;
  readonly rules: ReturnType<typeof compileScanRules>;
  readonly store: FindingStore;
  readonly exclusions: ScanExclusion[];
  readonly unscannedPaths: string[];
  readonly skipped: ScanSkipped[];
  filesScanned: number;
  filesTotal: number;
  linesScanned: number;
  bytesScanned: number;
  gitObjectsScanned: number;
  cancelled: boolean;
  readonly progress: ScanProgress;
}

class LineScanner {
  private readonly state: ScanState;
  private readonly showSecrets: boolean;
  private readonly disabledRules: ReadonlySet<string>;

  constructor(state: ScanState, showSecrets: boolean) {
    this.state = state;
    this.showSecrets = showSecrets;
    this.disabledRules = new Set(
      state.policy.excludedRules.map((item) => item.id.trim()).filter((id) => id !== ''),
    );
  }

  scanLine(
    line: string,
    file: string,
    lineNo: number,
    source: ScanLocation['source'],
    pathContext: ScanContext,
    blob?: string,
  ): void {
    if (line.length === 0) return;
    const comment = isCommentLine(line);
    const occupied: Span[] = [];
    const rules = this.state.rules.lineRules;
    for (const rule of rules) {
      if (this.disabledRules.has(rule.id)) continue;
      if (rule.contextPattern !== undefined && !rule.contextPattern.test(line)) continue;
      const regex = rule.regex;
      regex.lastIndex = 0;
      let match: RegExpExecArray | null;
      let guard = 0;
      while ((match = regex.exec(line)) !== null) {
        guard += 1;
        if (guard > 50) break;
        if (match[0] === '') {
          regex.lastIndex += 1;
          continue;
        }
        const rawValue = rule.valueGroup > 0 ? match[rule.valueGroup] : match[0];
        if (rawValue === undefined || rawValue === '') continue;
        const offsetInMatch = rule.valueGroup > 0 ? match[0].indexOf(rawValue) : 0;
        const valueStart = match.index + Math.max(0, offsetInMatch);
        const valueEnd = valueStart + rawValue.length;
        if (overlaps(occupied, valueStart, valueEnd)) continue;
        if (rule.placeholderGuard === true && looksLikePlaceholder(rawValue)) continue;
        if (rule.validator !== undefined && !rule.validator(rawValue, line)) continue;
        occupied.push({ start: valueStart, end: valueEnd });
        const { level, context } = contextLevel(rule.level, pathContext, comment);
        const location: ScanLocation = {
          file,
          line: lineNo,
          column: valueStart + 1,
          source,
          ...(blob === undefined ? {} : { blob }),
        };
        this.state.store.add({
          ruleId: rule.id,
          ruleName: rule.name,
          category: rule.category,
          baseLevel: rule.level,
          level,
          context,
          title: rule.name,
          description: rule.description,
          remediation: rule.remediation,
          material: rawValue,
          ...(this.showSecrets ? { value: rawValue } : {}),
          location,
        });
      }
    }

    if (this.state.policy.entropyEnabled) {
      const entropyEnabled =
        !this.disabledRules.has('entropy') &&
        !(this.disabledRules.has('entropy-base64') && this.disabledRules.has('entropy-hex'));
      const candidates = detectEntropyInLine(
        line,
        { threshold: this.state.policy.entropyThreshold, enabled: entropyEnabled },
        occupied,
      );
      for (const candidate of candidates) {
        const ruleId = candidate.kind === 'hex' ? 'entropy-hex' : 'entropy-base64';
        if (this.disabledRules.has(ruleId)) continue;
        const { level, context } = contextLevel('L3', pathContext, comment);
        const location: ScanLocation = {
          file,
          line: lineNo,
          column: candidate.index + 1,
          source,
          ...(blob === undefined ? {} : { blob }),
        };
        this.state.store.add({
          ruleId,
          ruleName: '高熵串',
          category: 'entropy',
          baseLevel: 'L3',
          level,
          context,
          title: candidate.kind === 'hex' ? '高熵 hex 串' : '高熵 base64 串',
          description: `长度 ${candidate.token.length}，Shannon 熵 ${candidate.entropy.toFixed(2)} bits/char（阈值 ${this.state.policy.entropyThreshold}）。`,
          remediation:
            '确认该高熵串是否为真实密钥；若是请轮换并移出仓库，否则加入黑名单排除项并写明 reason。',
          material: candidate.token,
          ...(this.showSecrets ? { value: candidate.token } : {}),
          location,
        });
      }
    }
  }
}

function overlaps(spans: readonly Span[], start: number, end: number): boolean {
  for (const span of spans) {
    if (start < span.end && end > span.start) return true;
  }
  return false;
}

function matchesAny(matcher: PathMatcher, relativePath: string): boolean {
  return matcher.matches(relativePath);
}

function applyPathRules(
  state: ScanState,
  relPath: string,
  source: ScanLocation['source'],
  blob: string | undefined,
): void {
  const name = relPath.split('/').pop() ?? relPath;
  const pathContext = classifyPathContext(relPath);
  for (const rule of state.rules.pathRules) {
    if (state.policy.excludedRules.some((item) => item.id.trim() === rule.id)) continue;
    if (!rule.test(relPath, name)) continue;
    const { level, context } = contextLevel(rule.level, pathContext, false);
    state.store.add({
      ruleId: rule.id,
      ruleName: rule.name,
      category: rule.category,
      baseLevel: rule.level,
      level,
      context,
      title: rule.name,
      description: rule.description,
      remediation: rule.remediation,
      material: relPath,
      location: {
        file: relPath,
        line: 1,
        column: 1,
        source,
        ...(blob === undefined ? {} : { blob }),
      },
    });
  }
}

function collectWorktree(
  root: string,
  policy: ResolvedScanPolicy,
  exclusions: ScanExclusion[],
  unscannedPaths: string[],
  skipped: ScanSkipped[],
): CollectedFile[] {
  const entries: CollectedFile[] = [];
  const includeMatcher = compileGlobMatcher(policy.include);
  const excludeMatchers = policy.exclude.map((item) => ({
    matcher: compileGlobMatcher([item.path]),
    reason: item.reason,
  }));
  const matchExclude = (relPath: string): ScanExclusion | undefined => {
    for (const item of excludeMatchers) {
      if (item.matcher.matches(relPath)) {
        return { path: relPath, reason: item.reason, source: 'config', kind: 'path' };
      }
    }
    return undefined;
  };

  const visitDirectory = (absDir: string, relDir: string): void => {
    let list: Dirent[];
    try {
      list = readdirSync(absDir, { withFileTypes: true });
    } catch (error) {
      skipped.push({
        path: relDir === '' ? '.' : `${relDir}/`,
        reason: 'unreadable',
        detail: error instanceof Error ? error.message : String(error),
        source: 'working-tree',
      });
      return;
    }
    list.sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of list) {
      const rel = relDir === '' ? entry.name : `${relDir}/${entry.name}`;
      const abs = join(absDir, entry.name);
      if (entry.isSymbolicLink()) {
        skipped.push({
          path: rel,
          reason: 'symlink',
          detail: '不跟随符号链接/联接点，避免越界扫描',
          source: 'working-tree',
        });
        continue;
      }
      if (entry.isDirectory()) {
        if (BUILTIN_IGNORED_DIRS.has(entry.name)) {
          exclusions.push({
            path: `${rel}/`,
            reason: BUILTIN_IGNORE_REASON,
            source: 'builtin',
            kind: 'dir',
          });
          // 白名单模式下这些目录同样属于未审区，明确列在「未扫描路径」清单里。
          if (policy.mode === 'whitelist') unscannedPaths.push(`${rel}/`);
          continue;
        }
        const excluded = matchExclude(rel);
        if (excluded !== undefined) {
          exclusions.push({ ...excluded, path: `${rel}/`, kind: 'dir' });
          continue;
        }
        visitDirectory(abs, rel);
        continue;
      }
      if (!entry.isFile()) {
        skipped.push({
          path: rel,
          reason: 'other',
          detail: '非常规文件',
          source: 'working-tree',
        });
        continue;
      }
      const excluded = matchExclude(rel);
      if (excluded !== undefined) {
        exclusions.push({ ...excluded, kind: 'path' });
        continue;
      }
      if (policy.mode === 'whitelist' && !matchesAny(includeMatcher, rel)) {
        unscannedPaths.push(rel);
        continue;
      }
      let size = 0;
      try {
        size = statSync(abs).size;
      } catch {
        size = 0;
      }
      entries.push({ rel, abs, size });
    }
  };

  visitDirectory(root, '');
  return entries;
}

interface GitHistoryResult {
  readonly summary: ScanGitSummary;
  readonly headBlobOids: ReadonlySet<string>;
  readonly remoteCommitSet: ReadonlySet<string> | undefined;
  readonly blobCommits: Map<string, readonly string[]>;
}

async function runGit(
  runner: GitCommandRunner,
  root: string,
  args: readonly string[],
  options: {
    readonly stdin?: string;
    readonly signal?: AbortSignal;
    readonly timeoutMs?: number;
    readonly maxOutputBytes?: number;
  } = {},
): Promise<{ ok: boolean; stdout: Buffer; stderr: string; error?: string }> {
  const result = await runner({
    args,
    cwd: root,
    ...(options.stdin === undefined ? {} : { stdin: options.stdin }),
    ...(options.signal === undefined ? {} : { signal: options.signal }),
    ...(options.timeoutMs === undefined ? {} : { timeoutMs: options.timeoutMs }),
    ...(options.maxOutputBytes === undefined ? {} : { maxOutputBytes: options.maxOutputBytes }),
  });
  const error =
    result.error ??
    (result.timedOut
      ? 'git 命令超时'
      : result.exitCode === 0
        ? undefined
        : result.stderr.trim() || `git 退出码 ${String(result.exitCode)}`);
  return {
    ok: error === undefined,
    stdout: result.stdout,
    stderr: result.stderr,
    ...(error === undefined ? {} : { error }),
  };
}

async function listBlobOids(
  runner: GitCommandRunner,
  root: string,
  args: readonly string[],
  signal: AbortSignal | undefined,
): Promise<Map<string, string>> {
  const result = await runGit(runner, root, args, { signal, timeoutMs: 120_000 });
  if (!result.ok) throw new Error(result.error ?? 'git 命令失败');
  const map = new Map<string, string>();
  const text = result.stdout.toString('utf8');
  for (const line of text.split(/\r?\n/)) {
    if (line === '') continue;
    const match = GIT_OBJECT_LINE.exec(line);
    if (match === null) continue;
    const oid = (match[1] ?? '').toLowerCase();
    const path = match[2] ?? '';
    if (path !== '' && !map.has(oid)) map.set(oid, path);
  }
  return map;
}

async function scanGitHistory(options: {
  readonly root: string;
  readonly runner: GitCommandRunner;
  readonly state: ScanState;
  readonly policy: ResolvedScanPolicy;
  readonly scanner: LineScanner;
  readonly signal?: AbortSignal;
  readonly reportProgress: (force?: boolean, currentPath?: string) => void;
}): Promise<GitHistoryResult> {
  const { root, runner, state, policy, scanner, signal, reportProgress } = options;
  const summaryBase = (available: boolean, extra: Partial<ScanGitSummary>): ScanGitSummary => ({
    requested: true,
    available,
    ...extra,
  });
  if (!existsSync(join(root, '.git'))) {
    // 仍可能位于 worktree 或 bare 仓库；用 rev-parse 确认。
  }
  const probe = await runGit(runner, root, ['rev-parse', '--is-inside-work-tree'], { signal });
  if (!probe.ok) {
    return {
      summary: summaryBase(false, {
        reason: probe.error ?? '不是 git 仓库或 git 不可用',
        note: '历史扫描未执行（工作树扫描不受影响）',
      }),
      headBlobOids: new Set<string>(),
      remoteCommitSet: undefined,
      blobCommits: new Map<string, readonly string[]>(),
    };
  }

  reportProgress(true, '.git');

  const allObjects = await listBlobOids(runner, root, ['rev-list', '--objects', '--all'], signal);
  const allOids = [...allObjects.keys()];
  let headBlobOids = new Set<string>();
  let headAvailable = false;
  const head = await runGit(runner, root, ['ls-tree', '-r', '--full-tree', 'HEAD'], { signal });
  if (head.ok) {
    headAvailable = true;
    for (const line of head.stdout.toString('utf8').split(/\r?\n/)) {
      const tab = line.indexOf('\t');
      if (tab === -1) continue;
      const meta = line.slice(0, tab).split(' ');
      const kind = meta[1];
      const oid = meta[2];
      const path = line.slice(tab + 1);
      if (kind === 'blob' && oid !== undefined) {
        headBlobOids.add(oid.toLowerCase());
        if (!allObjects.has(oid.toLowerCase())) allObjects.set(oid.toLowerCase(), path);
      }
    }
  }
  // 只保留 blob：通过 cat-file --batch-check 获取类型与大小。
  const blobCandidates: Array<{
    readonly oid: string;
    readonly path: string;
    readonly size: number;
  }> = [];
  let objectsListed = allOids.length;
  let binarySkipped = 0;
  let tooLargeSkipped = 0;
  if (allOids.length > 0) {
    const check = await runGit(runner, root, ['cat-file', '--batch-check'], {
      stdin: `${allOids.join('\n')}\n`,
      signal,
      timeoutMs: 120_000,
    });
    if (!check.ok) {
      return {
        summary: summaryBase(false, {
          reason: check.error ?? 'git cat-file --batch-check 失败',
          note: '历史扫描未完成；工作树扫描不受影响',
        }),
        headBlobOids,
        remoteCommitSet: undefined,
        blobCommits: new Map<string, readonly string[]>(),
      };
    }
    for (const line of check.stdout.toString('utf8').split(/\r?\n/)) {
      if (line === '') continue;
      const parts = line.split(' ');
      if (parts.length < 3) continue;
      const oid = (parts[0] ?? '').toLowerCase();
      const type = parts[1];
      const size = Number(parts[2]);
      if (type !== 'blob' || !Number.isFinite(size)) continue;
      const path = allObjects.get(oid) ?? `<unknown:${oid}>`;
      applyPathRules(state, path, 'git', oid);
      if (size > policy.maxBlobBytes) {
        tooLargeSkipped += 1;
        state.skipped.push({
          path,
          reason: 'too-large',
          size,
          detail: `blob ${oid} 超过上限 ${policy.maxBlobBytes} 字节，未扫描`,
          source: 'git',
        });
        continue;
      }
      blobCandidates.push({ oid, path, size });
    }
  }
  const blobsTotal = blobCandidates.length;
  let blobsScanned = 0;
  let blobsSkipped = tooLargeSkipped;

  // 按体积分块取内容（流式 cat-file --batch），单块不超过 8MB。
  const chunkBudget = 8 * 1024 * 1024;
  let cursor = 0;
  while (cursor < blobCandidates.length && !state.cancelled && signal?.aborted !== true) {
    const chunk: typeof blobCandidates = [];
    let chunkBytes = 0;
    while (cursor < blobCandidates.length) {
      const candidate = blobCandidates[cursor];
      if (candidate === undefined) break;
      if (chunk.length > 0 && (chunkBytes + candidate.size > chunkBudget || chunk.length >= 200))
        break;
      chunk.push(candidate);
      chunkBytes += candidate.size;
      cursor += 1;
    }
    if (chunk.length === 0) break;
    const batch = await runGit(runner, root, ['cat-file', '--batch'], {
      stdin: `${chunk.map((item) => item.oid).join('\n')}\n`,
      signal,
      timeoutMs: 120_000,
      maxOutputBytes: 128 * 1024 * 1024,
    });
    if (!batch.ok) {
      if (batch.error === 'BM_SCAN_ABORTED' || isAborted(signal)) {
        state.cancelled = true;
        break;
      }
      return {
        summary: summaryBase(false, {
          reason: batch.error ?? 'git cat-file --batch 失败',
          objectsListed,
          blobsTotal,
          blobsScanned,
          blobsSkipped,
          binarySkipped,
          tooLargeSkipped,
          headAvailable,
          note: '历史扫描中断；工作树扫描不受影响',
        }),
        headBlobOids,
        remoteCommitSet: undefined,
        blobCommits: new Map<string, readonly string[]>(),
      };
    }
    const byOid = new Map<string, { path: string; size: number }>();
    for (const item of chunk) byOid.set(item.oid, { path: item.path, size: item.size });
    const buffer = batch.stdout;
    let position = 0;
    while (position < buffer.length) {
      if (isAborted(signal)) {
        state.cancelled = true;
        break;
      }
      const headerEnd = buffer.indexOf(0x0a, position);
      if (headerEnd === -1) break;
      const header = buffer.subarray(position, headerEnd).toString('utf8');
      const parts = header.split(' ');
      position = headerEnd + 1;
      if (parts.length >= 3 && parts[1] === 'blob') {
        const oid = (parts[0] ?? '').toLowerCase();
        const size = Number(parts[2]);
        if (!Number.isFinite(size) || size < 0 || position + size > buffer.length) break;
        const content = buffer.subarray(position, position + size);
        position += size;
        // 跳过对象后的换行。
        if (buffer[position] === 0x0a) position += 1;
        const info = byOid.get(oid);
        const relPath = info?.path ?? allObjects.get(oid) ?? `<unknown:${oid}>`;
        blobsScanned += 1;
        state.gitObjectsScanned += 1;
        state.bytesScanned += content.length;
        if (content.includes(0)) {
          binarySkipped += 1;
          blobsSkipped += 1;
          state.skipped.push({
            path: relPath,
            reason: 'binary',
            size: content.length,
            detail: `blob ${oid} 含 NUL 字节，按二进制跳过`,
            source: 'git',
          });
        } else {
          const text = content.toString('utf8');
          const pathContext = classifyPathContext(relPath);
          let lineStart = 0;
          let lineNo = 0;
          while (lineStart <= text.length) {
            if (state.cancelled) break;
            const newline = text.indexOf('\n', lineStart);
            let line: string;
            if (newline === -1) {
              if (lineStart >= text.length) break;
              line = text.slice(lineStart);
              lineStart = text.length + 1;
            } else {
              line = text.slice(lineStart, newline);
              lineStart = newline + 1;
            }
            if (line.endsWith('\r')) line = line.slice(0, -1);
            lineNo += 1;
            state.linesScanned += 1;
            scanner.scanLine(line, relPath, lineNo, 'git', pathContext, oid);
            if (lineNo % PROGRESS_LINE_INTERVAL === 0) {
              reportProgress(false, relPath);
              if (isAborted(signal)) {
                state.cancelled = true;
                break;
              }
            }
          }
        }
      } else if (parts.length >= 2 && parts[1] === 'missing') {
        // 对象缺失：跳过。
        blobsSkipped += 1;
      }
    }
    reportProgress(false, '.git');
  }

  const remoteResult = await runGit(
    runner,
    root,
    ['for-each-ref', '--format=%(refname)', 'refs/remotes'],
    {
      signal,
    },
  );
  let remoteRefs = false;
  let remoteCommitSet: Set<string> | undefined;
  if (remoteResult.ok && remoteResult.stdout.toString('utf8').trim() !== '') {
    remoteRefs = true;
    const remoteRevs = await runGit(runner, root, ['rev-list', '--remotes'], { signal });
    if (remoteRevs.ok) {
      remoteCommitSet = new Set<string>();
      for (const line of remoteRevs.stdout.toString('utf8').split(/\r?\n/)) {
        const commit = line.trim();
        if (commit !== '') remoteCommitSet.add(commit);
      }
    }
  }

  const summary: ScanGitSummary = {
    requested: true,
    available: true,
    objectsListed,
    blobsTotal,
    blobsScanned,
    blobsSkipped,
    binarySkipped,
    tooLargeSkipped,
    headAvailable,
    remoteRefs,
    note:
      remoteRefs === false
        ? '没有远端跟踪引用：是否已推送标注为 unknown（离线不联网比对）'
        : '是否已推送依据本地远端跟踪引用（可能过期；未联网核对远端）',
  };
  return {
    summary,
    headBlobOids,
    remoteCommitSet,
    blobCommits: new Map<string, readonly string[]>(),
  };
}

async function attachHistoryInfo(
  findings: MutableFinding[],
  git: GitHistoryResult,
  options: {
    readonly root: string;
    readonly runner: GitCommandRunner;
    readonly signal?: AbortSignal;
    readonly maxCommits: number;
  },
): Promise<void> {
  const commitsCache = new Map<string, readonly string[]>();
  for (const finding of findings) {
    const gitLocations = finding.locations.filter((location) => location.source === 'git');
    if (gitLocations.length === 0) continue;
    const blobOids = new Set<string>();
    for (const location of gitLocations) {
      if (location.blob !== undefined) blobOids.add(location.blob);
    }
    const commits = new Set<string>();
    for (const oid of blobOids) {
      let list = commitsCache.get(oid);
      if (list === undefined) {
        if (isAborted(options.signal)) list = [];
        else {
          const result = await runGit(
            options.runner,
            options.root,
            ['log', '--all', '--format=%H', `--find-object=${oid}`],
            {
              timeoutMs: 20_000,
              ...(options.signal === undefined ? {} : { signal: options.signal }),
            },
          );
          list = result.ok
            ? result.stdout
                .toString('utf8')
                .split(/\r?\n/)
                .map((line) => line.trim())
                .filter((line) => line !== '')
            : [];
        }
        commitsCache.set(oid, list);
      }
      for (const commit of list) commits.add(commit);
    }
    const sorted = [...commits].sort();
    const truncated = sorted.length > options.maxCommits;
    const visible = truncated ? sorted.slice(0, options.maxCommits) : sorted;
    const inHead = gitLocations.some(
      (location) => location.blob !== undefined && git.headBlobOids.has(location.blob),
    );
    const hasWorkingTree = finding.locations.some((location) => location.source === 'working-tree');
    let pushed: ScanPushedStatus = 'unknown';
    if (git.remoteCommitSet !== undefined && visible.length > 0) {
      const pushedCount = visible.filter(
        (commit) => git.remoteCommitSet?.has(commit) === true,
      ).length;
      if (pushedCount === visible.length) pushed = 'pushed';
      else if (pushedCount === 0) pushed = 'not-pushed';
      else pushed = 'mixed';
    }
    finding.history = {
      historyOnly: !inHead && !hasWorkingTree,
      inHead,
      commits: visible,
      ...(truncated ? { commitsTruncated: true } : {}),
      pushed,
    };
  }
}

function buildSummary(
  store: FindingStore,
  state: ScanState,
  findings: readonly MutableFinding[],
  filteredOut: number,
): ScanSummary {
  const byLevel: Record<ScanLevel, number> = { L0: 0, L1: 0, L2: 0, L3: 0, L4: 0 };
  const byCategory: Record<string, number> = {};
  for (const finding of findings) {
    byLevel[finding.level] += 1;
    byCategory[finding.category] = (byCategory[finding.category] ?? 0) + 1;
  }
  void store;
  return {
    total: findings.length,
    filteredOut,
    byLevel,
    byCategory,
    filesScanned: state.filesScanned,
    filesSkipped: state.skipped.length,
    unscannedPaths: state.unscannedPaths.length,
    linesScanned: state.linesScanned,
    bytesScanned: state.bytesScanned,
  };
}

function toPublicFinding(finding: MutableFinding, showSecrets: boolean): ScanFinding {
  const base: ScanFinding = {
    fingerprint: finding.fingerprint,
    ruleId: finding.ruleId,
    ruleName: finding.ruleName,
    category: finding.category,
    level: finding.level,
    baseLevel: finding.baseLevel,
    context: finding.context,
    title: finding.title,
    description: finding.description,
    locations: finding.locations.map((location) => ({ ...location })),
    ...(finding.locationsTruncated ? { locationsTruncated: true } : {}),
    occurrenceCount: finding.occurrenceCount,
    ...(finding.history === undefined ? {} : { history: finding.history }),
    remediation: finding.remediation,
    ...(showSecrets && finding.value !== undefined ? { value: finding.value } : {}),
  };
  return base;
}

export function buildLlmReviewPayload(report: ScanReport): ScanLlmReviewPayload {
  return {
    tool: `${report.tool.name}@${report.tool.version}`,
    generatedAt: report.generatedAt,
    rulesVersion: report.tool.rulesVersion,
    root: report.root,
    mode: report.mode,
    findings: report.findings.map((finding) => ({
      fingerprint: finding.fingerprint,
      ruleId: finding.ruleId,
      level: finding.level,
      category: finding.category,
      context: finding.context,
      locations: finding.locations.map((location) => ({
        file: location.file,
        line: location.line,
        column: location.column,
        source: location.source,
      })),
      ...(finding.history === undefined ? {} : { historyOnly: finding.history.historyOnly }),
    })),
  };
}

/**
 * 执行一次脱敏扫描（工作树 + 可选 git 历史）。
 * 默认不联网、不调用外部 API；报告默认不含明文值（showSecrets 显式开启时除外）。
 */
export async function scanProject(options: ScanProjectOptions): Promise<ScanReport> {
  const startedAt = Date.now();
  const now = options.now ?? (() => new Date());
  let policy: ResolvedScanPolicy;
  try {
    policy = normalizeScanPolicy(options.config);
  } catch (error) {
    if (error instanceof ScanConfigError) throw error;
    throw new ScanConfigError([
      { code: 'BM_SCAN_INVALID_POLICY', path: 'scan', message: String(error) },
    ]);
  }
  const root = resolve(options.root);
  if (!existsSync(root)) {
    throw new ScanError('BM_SCAN_TARGET_NOT_FOUND', `扫描目标不存在：${root}`);
  }
  let rootStat;
  try {
    rootStat = statSync(root);
  } catch (error) {
    throw new ScanError(
      'BM_SCAN_TARGET_UNREADABLE',
      `无法读取扫描目标：${error instanceof Error ? error.message : String(error)}`,
    );
  }
  if (!rootStat.isDirectory() && !rootStat.isFile()) {
    throw new ScanError('BM_SCAN_INVALID_TARGET', `扫描目标必须是目录或文件：${root}`);
  }
  const showSecrets = options.showSecrets === true;
  const maxLocations = options.maxLocationsPerFinding ?? DEFAULT_MAX_LOCATIONS;
  const maxCommits = options.maxCommitsPerFinding ?? DEFAULT_MAX_COMMITS;
  const signal = options.signal;
  const rules = compileScanRules(policy);
  const store = new FindingStore(showSecrets, maxLocations);
  const state: ScanState = {
    policy,
    rules,
    store,
    exclusions: [] as ScanExclusion[],
    unscannedPaths: [] as string[],
    skipped: [] as ScanSkipped[],
    filesScanned: 0,
    filesTotal: 0,
    linesScanned: 0,
    bytesScanned: 0,
    gitObjectsScanned: 0,
    cancelled: false,
    progress: emptyProgress('collect'),
  };
  const scanner = new LineScanner(state, showSecrets);
  const emitProgress = (
    phase: ScanProgress['phase'],
    _force = false,
    currentPath?: string,
  ): void => {
    const progress: ScanProgress = {
      phase,
      filesScanned: state.filesScanned,
      filesTotal: state.filesTotal,
      linesScanned: state.linesScanned,
      bytesScanned: state.bytesScanned,
      gitObjectsScanned: state.gitObjectsScanned,
      ...(currentPath === undefined ? {} : { currentPath }),
      ...(state.filesTotal > 0
        ? { percent: Math.min(100, Math.round((state.filesScanned / state.filesTotal) * 100)) }
        : {}),
    };
    options.onProgress?.(progress);
  };

  const reportProgress = (force = false, currentPath?: string): void => {
    emitProgress('scan', force, currentPath);
  };
  const gitProgress = (force = false, currentPath?: string): void => {
    emitProgress('git', force, currentPath);
  };

  emitProgress('collect', true);

  // 目标收集。
  let files: CollectedFile[];
  if (rootStat.isFile()) {
    const rel = basename(root);
    files = [{ rel, abs: root, size: rootStat.size }];
  } else {
    files = collectWorktree(root, policy, state.exclusions, state.unscannedPaths, state.skipped);
  }
  state.filesTotal = files.length;
  emitProgress('scan', true);

  // 工作树扫描。
  for (const file of files) {
    if (isAborted(signal)) {
      state.cancelled = true;
      break;
    }
    applyPathRules(state, file.rel, 'working-tree', undefined);
    if (file.size > policy.maxFileBytes) {
      state.skipped.push({
        path: file.rel,
        reason: 'too-large',
        size: file.size,
        detail: `文件超过上限 ${policy.maxFileBytes} 字节，未扫描`,
        source: 'working-tree',
      });
      continue;
    }
    let buffer: Buffer;
    try {
      buffer = readFileSync(file.abs);
    } catch (error) {
      state.skipped.push({
        path: file.rel,
        reason: 'unreadable',
        detail: error instanceof Error ? error.message : String(error),
        source: 'working-tree',
      });
      continue;
    }
    state.filesScanned += 1;
    state.bytesScanned += buffer.length;
    if (buffer.includes(0)) {
      state.skipped.push({
        path: file.rel,
        reason: 'binary',
        size: buffer.length,
        detail: '含 NUL 字节，按二进制跳过',
        source: 'working-tree',
      });
      emitProgress('scan', false, file.rel);
      continue;
    }
    const text = buffer.toString('utf8');
    const pathContext = classifyPathContext(file.rel);
    let lineStart = 0;
    let lineNo = 0;
    while (lineStart <= text.length) {
      if (isAborted(signal)) {
        state.cancelled = true;
        break;
      }
      const newline = text.indexOf('\n', lineStart);
      let line: string;
      if (newline === -1) {
        if (lineStart >= text.length) break;
        line = text.slice(lineStart);
        lineStart = text.length + 1;
      } else {
        line = text.slice(lineStart, newline);
        lineStart = newline + 1;
      }
      if (line.endsWith('\r')) line = line.slice(0, -1);
      lineNo += 1;
      state.linesScanned += 1;
      scanner.scanLine(line, file.rel, lineNo, 'working-tree', pathContext);
      if (lineNo % PROGRESS_LINE_INTERVAL === 0) emitProgress('scan', false, file.rel);
    }
    emitProgress('scan', false, file.rel);
    if (state.cancelled) break;
  }

  // git 历史扫描。
  let gitResult: GitHistoryResult = {
    summary: {
      requested: policy.history,
      available: false,
      ...(policy.history
        ? {}
        : { reason: '未请求历史扫描（config.history=false 且未传 --history）' }),
    },
    headBlobOids: new Set<string>(),
    remoteCommitSet: undefined,
    blobCommits: new Map<string, readonly string[]>(),
  };
  if (policy.history && !state.cancelled && rootStat.isDirectory()) {
    emitProgress('git', true, '.git');
    if (isAborted(signal)) {
      state.cancelled = true;
    } else {
      try {
        gitResult = await scanGitHistory({
          root,
          runner: options.gitRunner ?? createDefaultGitRunner(),
          state,
          policy,
          scanner,
          ...(signal === undefined ? {} : { signal }),
          reportProgress: gitProgress,
        });
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        if (message === 'BM_SCAN_ABORTED' || isAborted(signal)) {
          state.cancelled = true;
        }
        gitResult = {
          summary: {
            requested: true,
            available: false,
            reason: message,
            note: '历史扫描失败；工作树扫描结果仍有效',
          },
          headBlobOids: new Set<string>(),
          remoteCommitSet: undefined,
          blobCommits: new Map<string, readonly string[]>(),
        };
      }
      if (isAborted(signal)) state.cancelled = true;
    }
    if (!state.cancelled) {
      emitProgress('git', true, '.git');
    }
  } else if (policy.history && rootStat.isFile()) {
    gitResult = {
      summary: {
        requested: true,
        available: false,
        reason: '历史扫描需要目录（git 仓库根）而非单个文件',
      },
      headBlobOids: new Set<string>(),
      remoteCommitSet: undefined,
      blobCommits: new Map<string, readonly string[]>(),
    };
  }

  emitProgress('finalize', true);
  const allFindings = store.all();
  if (
    gitResult.summary.available &&
    allFindings.some((item) => item.locations.some((loc) => loc.source === 'git'))
  ) {
    try {
      await attachHistoryInfo(allFindings, gitResult, {
        root,
        runner: options.gitRunner ?? createDefaultGitRunner(),
        ...(signal === undefined ? {} : { signal }),
        maxCommits,
      });
    } catch {
      // 历史元信息失败不阻塞报告；保留 finding 基本位置。
    }
  }

  const minRank = SCAN_LEVEL_RANK[policy.minLevel];
  const filtered = allFindings.filter((finding) => SCAN_LEVEL_RANK[finding.level] >= minRank);
  const filteredOut = allFindings.length - filtered.length;
  filtered.sort((a, b) => {
    const level = SCAN_LEVEL_RANK[b.level] - SCAN_LEVEL_RANK[a.level];
    if (level !== 0) return level;
    const rule = a.ruleId.localeCompare(b.ruleId);
    if (rule !== 0) return rule;
    const aLoc = a.locations[0];
    const bLoc = b.locations[0];
    const file = (aLoc?.file ?? '').localeCompare(bLoc?.file ?? '');
    if (file !== 0) return file;
    return (aLoc?.line ?? 0) - (bLoc?.line ?? 0);
  });
  const publicFindings = filtered.map((finding) => toPublicFinding(finding, showSecrets));
  const summary = buildSummary(store, state, filtered, filteredOut);
  state.unscannedPaths.sort();
  const reportExclusions: ScanExclusion[] = [
    ...state.exclusions.map((item) => ({ ...item })),
    ...state.policy.excludedRules.map((item) => ({
      path: `rule:${item.id}`,
      reason: item.reason,
      source: 'config' as const,
      kind: 'rule' as const,
    })),
  ];
  const report: ScanReport = {
    formatVersion: SCAN_REPORT_FORMAT_VERSION,
    tool: {
      name: SCAN_TOOL_NAME,
      version: SCAN_TOOL_VERSION,
      rulesVersion: SCAN_RULES_VERSION,
    },
    generatedAt: now().toISOString(),
    root,
    mode: policy.mode,
    status: state.cancelled ? 'cancelled' : 'completed',
    interrupted: state.cancelled,
    showSecrets,
    minLevel: policy.minLevel,
    durationMs: Date.now() - startedAt,
    summary,
    findings: publicFindings,
    exclusions: reportExclusions,
    unscannedPaths: [...state.unscannedPaths],
    unscannedTotal: state.unscannedPaths.length,
    skipped: state.skipped,
    git: gitResult.summary,
    network: {
      externalCalls: 0,
      llmReviewEnabled: policy.llmReviewEnabled,
      llmReviewPerformed: false,
      note: '扫描器不发起任何网络请求，也不调用外部 API；git 命令仅操作本地对象库。',
    },
    llmReview: {
      enabled: policy.llmReviewEnabled,
      performed: false,
      note: 'LLM 复核默认关闭；扫描器本身不联网。',
    },
  };

  let finalReport = report;
  if (policy.llmReviewEnabled) {
    const payload = buildLlmReviewPayload(report);
    if (options.llmReviewer === undefined) {
      finalReport = {
        ...report,
        llmReview: {
          enabled: true,
          performed: false,
          note: '已启用 LLM 复核但未注入复核器；扫描器自身不联网，未调用任何外部 API。',
        },
      };
    } else {
      try {
        const result = await options.llmReviewer(payload);
        const summaryText =
          result !== undefined && result !== null && typeof result.summary === 'string'
            ? result.summary
            : undefined;
        finalReport = {
          ...report,
          llmReview: {
            enabled: true,
            performed: true,
            ...(summaryText === undefined ? {} : { summary: summaryText }),
            note: '送入复核器的仅为脱敏后的规则/位置/指纹信息，不含命中明文值。',
          },
          network: {
            ...report.network,
            llmReviewPerformed: true,
            note: '扫描器自身不联网；LLM 复核由外部注入的复核器执行（载荷已脱敏）。',
          },
        };
      } catch (error) {
        finalReport = {
          ...report,
          llmReview: {
            enabled: true,
            performed: false,
            note: `LLM 复核器调用失败：${error instanceof Error ? error.message : String(error)}`,
          },
        };
      }
    }
  }

  emitProgress('done', true);
  return finalReport;
}

export function summarizeReportForAudit(report: ScanReport): string {
  const parts = SCAN_LEVELS.map((level) => `${level}=${report.summary.byLevel[level]}`).join(',');
  return `扫描 ${report.root} 状态=${report.status} 命中=${report.summary.total}（${parts}）文件=${report.summary.filesScanned} 行=${report.summary.linesScanned} 用时=${report.durationMs}ms showSecrets=${report.showSecrets} 模式=${report.mode}`;
}
