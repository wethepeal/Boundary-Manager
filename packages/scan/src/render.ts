import {
  SCAN_LEVEL_LABELS,
  SCAN_LEVEL_RANK,
  SCAN_LEVELS,
  type ScanFinding,
  type ScanLevel,
  type ScanReport,
} from './types.js';

export type ScanReportFormat = 'json' | 'md' | 'sarif';

export const SCAN_REPORT_FORMATS: readonly ScanReportFormat[] = ['json', 'md', 'sarif'];

export function isScanReportFormat(value: unknown): value is ScanReportFormat {
  return value === 'json' || value === 'md' || value === 'sarif';
}

function levelTone(level: ScanLevel): 'error' | 'warning' | 'note' {
  if (level === 'L4' || level === 'L3') return 'error';
  if (level === 'L2') return 'warning';
  return 'note';
}

function sourceLabel(source: 'working-tree' | 'git'): string {
  return source === 'git' ? 'git 历史' : '工作树';
}

function formatLocations(finding: ScanFinding): string[] {
  const lines: string[] = [];
  for (const location of finding.locations) {
    const blob = location.blob === undefined ? '' : ` blob=${location.blob.slice(0, 12)}`;
    lines.push(
      `- \`${location.file}:${location.line}:${location.column}\`（${sourceLabel(location.source)}${blob}）`,
    );
  }
  if (finding.locationsTruncated === true) {
    lines.push(`- （位置列表已截断；共出现 ${finding.occurrenceCount} 次）`);
  }
  return lines;
}

function renderFindingMarkdown(finding: ScanFinding): string {
  const out: string[] = [];
  out.push(`### [${finding.level}] ${finding.title} · \`${finding.ruleId}\``);
  out.push('');
  out.push(
    `- 规则：${finding.ruleName} · 类别：${finding.category} · 等级：${SCAN_LEVEL_LABELS[finding.level]}（原始 ${finding.baseLevel}，上下文 ${finding.context}）`,
  );
  out.push(`- 指纹：\`${finding.fingerprint}\` · 出现次数：${finding.occurrenceCount}`);
  out.push(`- 说明：${finding.description}`);
  if (finding.history !== undefined) {
    const history = finding.history;
    out.push(
      `- 历史状态：${history.historyOnly ? '**history-only**（已从 HEAD 删除，仅存在于历史）' : history.inHead ? '仍在 HEAD' : '工作树仍存在'}`,
    );
    out.push(`- 仍在 HEAD：${history.inHead ? '是' : '否'}`);
    if (history.commits.length === 0) {
      out.push('- 所在 commit：（未找到，可能对象已不可达或 git 元数据缺失）');
    } else {
      out.push(
        `- 所在 commit：${history.commits.map((commit) => `\`${commit}\``).join('、')}${history.commitsTruncated === true ? '（已截断）' : ''}`,
      );
    }
    const pushedLabel: Record<string, string> = {
      pushed: '已推送（依据本地远端跟踪引用）',
      'not-pushed': '未推送（依据本地远端跟踪引用）',
      mixed: '部分已推送（依据本地远端跟踪引用）',
      unknown: '未知（无远端跟踪引用；离线不联网比对）',
    };
    out.push(`- 是否已推送：${pushedLabel[history.pushed] ?? history.pushed}`);
  }
  out.push('- 位置：');
  out.push(...formatLocations(finding));
  if (finding.value !== undefined) {
    out.push('');
    out.push('> 命中值（显式 showSecrets 开启，报告含明文；请妥善保管报告）：');
    out.push('');
    out.push('```text');
    out.push(finding.value);
    out.push('```');
  }
  out.push('');
  out.push(`修复建议：${finding.remediation}`);
  out.push('');
  return out.join('\n');
}

export function renderMarkdownReport(report: ScanReport): string {
  const out: string[] = [];
  out.push('# Boundary Manager 脱敏扫描报告');
  out.push('');
  out.push(`- 生成时间：${report.generatedAt}`);
  out.push(`- 扫描目标：\`${report.root}\``);
  out.push(
    `- 模式：${report.mode === 'whitelist' ? '白名单（只扫描给定范围）' : '黑名单（默认扫描全部，排除项列出理由）'}`,
  );
  out.push(`- 状态：${report.status}${report.interrupted ? '（已中断，报告为部分结果）' : ''}`);
  out.push(
    `- 规则包：${report.tool.rulesVersion} · 工具：${report.tool.name}@${report.tool.version}`,
  );
  out.push(`- 等级阈值：${report.minLevel} · 用时：${report.durationMs}ms`);
  out.push(
    `- 报告是否含明文：${report.showSecrets ? '是（显式 showSecrets）' : '否（默认已脱敏）'}`,
  );
  out.push('');
  out.push('> **修复强提示（置顶，不可折叠）**：若命中项已经推送到任何远端，仅重写本地历史不够，');
  out.push('> **必须立即在服务商侧轮换/吊销对应密钥**。未推送时可使用本地历史重写工具清理：');
  out.push('>');
  out.push('> ```bash');
  out.push('> # 方案 A（BFG）：先备份，再替换敏感值并重写所有分支');
  out.push('> bfg --replace-text sensitive.txt --no-blob-protection <repo>.git');
  out.push('> git reflog expire --expire=now --all && git gc --prune=now --aggressive');
  out.push('>');
  out.push('> # 方案 B（git filter-repo）：按路径或敏感值清理历史');
  out.push('> git filter-repo --path <sensitive-path> --invert-paths');
  out.push('> # 或按替换规则：git filter-repo --replace-text sensitive.txt');
  out.push('> ```');
  out.push('');
  out.push('## 摘要');
  out.push('');
  out.push('| 等级 | 数量 |');
  out.push('| --- | --- |');
  for (const level of SCAN_LEVELS) {
    out.push(`| ${SCAN_LEVEL_LABELS[level]} | ${report.summary.byLevel[level]} |`);
  }
  out.push(`| **命中合计** | **${report.summary.total}** |`);
  out.push('');
  out.push(`- 低于阈值被过滤：${report.summary.filteredOut}`);
  out.push(
    `- 扫描文件：${report.summary.filesScanned} · 跳过文件：${report.summary.filesSkipped} · 未扫描路径：${report.summary.unscannedPaths}`,
  );
  out.push(`- 扫描行数：${report.summary.linesScanned} · 读取字节：${report.summary.bytesScanned}`);
  const categories = Object.entries(report.summary.byCategory);
  if (categories.length > 0) {
    out.push(`- 分类统计：${categories.map(([key, value]) => `${key}=${value}`).join(' · ')}`);
  }
  out.push('');
  out.push('## Git 历史');
  out.push('');
  if (!report.git.requested) {
    out.push('- 未请求历史扫描（config.history=false 或未传 --history）。');
  } else if (!report.git.available) {
    out.push(`- 历史扫描不可用：${report.git.reason ?? '未知原因'}`);
  } else {
    out.push(
      `- 对象数：${report.git.objectsListed ?? 0} · blob：${report.git.blobsTotal ?? 0}（已扫描 ${report.git.blobsScanned ?? 0}，跳过 ${report.git.blobsSkipped ?? 0}）`,
    );
    out.push(
      `- 二进制跳过：${report.git.binarySkipped ?? 0} · 超限跳过：${report.git.tooLargeSkipped ?? 0}`,
    );
    out.push(
      `- HEAD 可用：${report.git.headAvailable === true ? '是' : '否'} · 远端跟踪引用：${report.git.remoteRefs === true ? '有' : '无（推送状态标注 unknown）'}`,
    );
    if (report.git.note !== undefined) out.push(`- 说明：${report.git.note}`);
  }
  if (report.git.note !== undefined && !report.git.available) {
    out.push(`- 说明：${report.git.note}`);
  }
  out.push('');
  out.push(`## 命中（${report.findings.length}）`);
  out.push('');
  if (report.findings.length === 0) {
    out.push('未发现达到阈值的命中项。');
    out.push('');
  } else {
    const sorted = [...report.findings].sort(
      (a, b) => SCAN_LEVEL_RANK[b.level] - SCAN_LEVEL_RANK[a.level],
    );
    for (const finding of sorted) {
      out.push(renderFindingMarkdown(finding));
    }
  }
  out.push('## 未扫描路径（白名单模式）');
  out.push('');
  if (report.mode !== 'whitelist') {
    out.push('黑名单模式：无白名单未覆盖清单（见下方排除项与跳过文件）。');
  } else if (report.unscannedPaths.length === 0) {
    out.push('白名单已覆盖全部文件。');
  } else {
    out.push(`共 ${report.unscannedTotal} 个路径不在白名单 include 范围内（未审区）：`);
    out.push('');
    const limit = 500;
    for (const path of report.unscannedPaths.slice(0, limit)) {
      out.push(`- \`${path}\``);
    }
    if (report.unscannedPaths.length > limit) {
      out.push(`- ……其余 ${report.unscannedPaths.length - limit} 个路径见 JSON 报告。`);
    }
  }
  out.push('');
  out.push(`## 排除项（${report.exclusions.length}）`);
  out.push('');
  if (report.exclusions.length === 0) {
    out.push('无排除项。');
  } else {
    out.push('| 路径 | 理由 | 来源 |');
    out.push('| --- | --- | --- |');
    for (const exclusion of report.exclusions) {
      out.push(
        `| \`${exclusion.path}\` | ${exclusion.reason.replace(/\|/g, '\\|')} | ${exclusion.source === 'builtin' ? '内置默认' : '配置'} |`,
      );
    }
  }
  out.push('');
  out.push(`## 跳过文件（${report.skipped.length}）`);
  out.push('');
  if (report.skipped.length === 0) {
    out.push('无跳过文件。');
  } else {
    out.push('| 路径 | 原因 | 详情 |');
    out.push('| --- | --- | --- |');
    for (const skip of report.skipped) {
      out.push(
        `| \`${skip.path}\` | ${skip.reason} | ${(skip.detail ?? '').replace(/\|/g, '\\|')} |`,
      );
    }
  }
  out.push('');
  out.push('## 离线与隐私');
  out.push('');
  out.push(`- 外部网络调用：${report.network.externalCalls}（${report.network.note}）`);
  out.push(
    `- LLM 复核：${report.llmReview.enabled ? '已启用' : '关闭（默认）'} · 已执行：${report.llmReview.performed ? '是' : '否'} · ${report.llmReview.note}`,
  );
  if (report.llmReview.summary !== undefined) {
    out.push(`- LLM 复核摘要：${report.llmReview.summary}`);
  }
  out.push('');
  return out.join('\n');
}

export function scanReportToSarif(report: ScanReport): Record<string, unknown> {
  const ruleMap = new Map<string, Record<string, unknown>>();
  for (const finding of report.findings) {
    if (ruleMap.has(finding.ruleId)) continue;
    ruleMap.set(finding.ruleId, {
      id: finding.ruleId,
      name: finding.ruleName,
      shortDescription: { text: finding.title },
      fullDescription: { text: finding.description },
      defaultConfiguration: { level: levelTone(finding.level) },
      properties: {
        category: finding.category,
        baseLevel: finding.baseLevel,
        remediation: finding.remediation,
      },
    });
  }
  const results = report.findings.map((finding) => {
    const properties: Record<string, unknown> = {
      level: finding.level,
      baseLevel: finding.baseLevel,
      category: finding.category,
      context: finding.context,
      fingerprint: finding.fingerprint,
      occurrenceCount: finding.occurrenceCount,
    };
    if (finding.history !== undefined) {
      properties.historyOnly = finding.history.historyOnly;
      properties.inHead = finding.history.inHead;
      properties.commits = finding.history.commits;
      properties.pushed = finding.history.pushed;
    }
    if (finding.value !== undefined) properties.value = finding.value;
    const messageText = `${finding.title}（${finding.ruleId}，${finding.level}）${finding.history?.historyOnly === true ? '：history-only，已从 HEAD 删除但存在于 git 历史' : ''}`;
    return {
      ruleId: finding.ruleId,
      level: levelTone(finding.level),
      message: { text: messageText },
      locations: finding.locations.map((location) => ({
        physicalLocation: {
          artifactLocation: { uri: location.file.replace(/\\/g, '/') },
          region: {
            startLine: Math.max(1, location.line),
            startColumn: Math.max(1, location.column),
          },
        },
        ...(location.source === 'git'
          ? { properties: { source: 'git', blob: location.blob } }
          : { properties: { source: 'working-tree' } }),
      })),
      properties,
    };
  });
  return {
    $schema: 'https://json.schemastore.org/sarif-2.1.0.json',
    version: '2.1.0',
    runs: [
      {
        tool: {
          driver: {
            name: 'Boundary Manager Scan',
            semanticVersion: report.tool.version,
            informationUri: 'https://github.com/boundary-manager/boundary-manager',
            rules: [...ruleMap.values()],
          },
        },
        results,
        invocations: [
          {
            executionSuccessful: report.status === 'completed',
            exitCode: report.status === 'completed' ? 0 : 1,
            properties: {
              interrupted: report.interrupted,
              mode: report.mode,
              root: report.root,
              showSecrets: report.showSecrets,
              minLevel: report.minLevel,
              generatedAt: report.generatedAt,
              rulesVersion: report.tool.rulesVersion,
              externalCalls: report.network.externalCalls,
            },
          },
        ],
        properties: {
          summary: report.summary,
          exclusions: report.exclusions,
          unscannedPaths: report.mode === 'whitelist' ? report.unscannedPaths : [],
          skipped: report.skipped,
          git: report.git,
        },
      },
    ],
  };
}

export function renderScanReport(report: ScanReport, format: ScanReportFormat): string {
  switch (format) {
    case 'json':
      return `${JSON.stringify(report, null, 2)}\n`;
    case 'sarif':
      return `${JSON.stringify(scanReportToSarif(report), null, 2)}\n`;
    case 'md':
      return renderMarkdownReport(report);
    default:
      return `${JSON.stringify(report, null, 2)}\n`;
  }
}
