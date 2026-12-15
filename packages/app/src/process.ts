import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { performance } from 'node:perf_hooks';

/**
 * 进程采样与控制的抽象（W4 只承诺 Windows v1，接口留抽象以便 macOS / Linux 后续实现）：
 * - ProcessSampler：读取进程表（Windows v1 用持久 PowerShell 子进程 + NtQuerySystemInformation，
 *   单次采样远低于 80ms；不依赖被弃用的 wmic）；
 * - ProcessKiller：终止进程（Windows v1 用 TerminateProcess，Node 的 process.kill 映射）；
 * - AppMetadataProvider：按需解析签名者 / 文件哈希（只对 blockBackground 需要这些维度的新进程调用）。
 */
export interface ProcessInfo {
  readonly pid: number;
  readonly ppid: number;
  readonly name: string;
  /** 可执行文件完整路径（如有）。 */
  readonly exe?: string;
  /** 进程创建时间（Unix 毫秒；用于识别 PID 复用）。 */
  readonly createTime?: number;
}

export interface ProcessSample {
  readonly processes: readonly ProcessInfo[];
  readonly source: string;
  readonly durationMs: number;
}

export interface ProcessSampler {
  sample(): Promise<ProcessSample>;
  /** 按需解析可执行文件路径（只对新增进程调用）。 */
  executablePath?(pid: number): Promise<string | undefined>;
  close?(): Promise<void>;
}

export interface ProcessKillOutcome {
  readonly ok: boolean;
  readonly error?: string;
  readonly code?: string;
}

export interface ProcessKiller {
  kill(pid: number): Promise<ProcessKillOutcome>;
}

export interface AppMetadataNeeds {
  readonly signer: boolean;
  readonly hash: boolean;
}

export interface AppProcessMetadata {
  readonly productName?: string;
  readonly signer?: string;
  readonly hash?: string;
}

export type AppMetadataProvider = (
  input: { readonly exe?: string; readonly name: string },
  needs: AppMetadataNeeds,
) => AppProcessMetadata | Promise<AppProcessMetadata>;

export interface ProcessBackend {
  readonly sampler: ProcessSampler;
  readonly metadataProvider: AppMetadataProvider;
  close(): Promise<void>;
}

export interface ParentChainEntry {
  readonly pid: number;
  readonly ppid: number;
  readonly name: string;
  readonly exe?: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** 对比前后两次进程表，返回新增（或同 PID 但创建时间变化 = PID 复用）的进程。 */
export function diffNewProcesses(
  previous: readonly ProcessInfo[],
  current: readonly ProcessInfo[],
): ProcessInfo[] {
  const previousByPid = new Map<number, ProcessInfo>();
  for (const process of previous) previousByPid.set(process.pid, process);
  const added: ProcessInfo[] = [];
  for (const process of current) {
    const old = previousByPid.get(process.pid);
    if (old === undefined) {
      added.push(process);
      continue;
    }
    if (
      process.createTime !== undefined &&
      old.createTime !== undefined &&
      process.createTime !== old.createTime
    ) {
      added.push(process);
    }
  }
  return added;
}

/** 沿 ppid 向上构建父进程链（不含自身），最多 maxDepth 层并防御循环。 */
export function buildParentChain(
  process: ProcessInfo,
  processes: readonly ProcessInfo[],
  maxDepth = 10,
): ParentChainEntry[] {
  const byPid = new Map<number, ProcessInfo>();
  for (const item of processes) byPid.set(item.pid, item);
  const chain: ParentChainEntry[] = [];
  const seen = new Set<number>([process.pid]);
  let currentPpid = process.ppid;
  for (let depth = 0; depth < maxDepth; depth += 1) {
    if (seen.has(currentPpid)) break;
    seen.add(currentPpid);
    const parent = byPid.get(currentPpid);
    if (parent === undefined) {
      if (currentPpid > 0) {
        chain.push({ pid: currentPpid, ppid: 0, name: 'unknown' });
      }
      break;
    }
    chain.push({
      pid: parent.pid,
      ppid: parent.ppid,
      name: parent.name,
      ...(parent.exe === undefined ? {} : { exe: parent.exe }),
    });
    if (parent.ppid === 0 || parent.ppid === parent.pid) break;
    currentPpid = parent.ppid;
  }
  return chain;
}

/** 把进程及其父进程链格式化为一行，便于审计理由阅读。 */
export function formatProcessChain(
  process: ProcessInfo,
  parentChain: readonly ParentChainEntry[],
): string {
  const self = `${process.name || 'unknown'}(${process.pid})`;
  const rest = parentChain.map((entry) => `${entry.name || 'unknown'}(${entry.pid})`);
  return [self, ...rest].join(' <- ');
}

const POWERSHELL_HELPER_SCRIPT = String.raw`
$ErrorActionPreference = 'Stop'
$source = @'
using System;
using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Security.Cryptography.X509Certificates;
using System.Text;
public static class BmAppProc {
  [StructLayout(LayoutKind.Sequential)]
  public struct UNICODE_STRING {
    public ushort Length;
    public ushort MaximumLength;
    public IntPtr Buffer;
  }
  [StructLayout(LayoutKind.Sequential)]
  public struct SYSTEM_PROCESS_INFORMATION {
    public uint NextEntryOffset;
    public uint NumberOfThreads;
    public long WorkingSetPrivateSize;
    public uint HardFaultCount;
    public uint NumberOfThreadsHighWatermark;
    public long CycleTime;
    public long CreateTime;
    public long UserTime;
    public long KernelTime;
    public UNICODE_STRING ImageName;
    public int BasePriority;
    public IntPtr UniqueProcessId;
    public IntPtr InheritedFromUniqueProcessId;
  }
  [DllImport("ntdll.dll")]
  static extern int NtQuerySystemInformation(int infoClass, IntPtr buffer, int length, out int returnLength);
  [DllImport("kernel32.dll", SetLastError = true)]
  static extern IntPtr OpenProcess(uint access, bool inherit, int pid);
  [DllImport("kernel32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
  static extern bool QueryFullProcessImageName(IntPtr handle, int flags, StringBuilder buffer, ref int size);
  [DllImport("kernel32.dll")]
  static extern bool CloseHandle(IntPtr handle);
  static string Esc(string value) {
    if (value == null) return "";
    return value.Replace("\\", "\\\\").Replace("\"", "\\\"").Replace("\r", " ").Replace("\n", " ");
  }
  public static string Sample() {
    int size = 1 << 20;
    IntPtr buf = Marshal.AllocHGlobal(size);
    try {
      for (int attempt = 0; attempt < 8; attempt++) {
        int needed = 0;
        int ret = NtQuerySystemInformation(5, buf, size, out needed);
        if (ret == unchecked((int)0xC0000004)) {
          size = needed + 65536;
          Marshal.FreeHGlobal(buf);
          buf = Marshal.AllocHGlobal(size);
          continue;
        }
        if (ret != 0) return "{\"error\":\"NTSTATUS " + ret + "\"}";
        StringBuilder sb = new StringBuilder();
        sb.Append("{\"processes\":[");
        long offset = 0;
        bool first = true;
        while (true) {
          IntPtr p = IntPtr.Add(buf, (int)offset);
          SYSTEM_PROCESS_INFORMATION spi = Marshal.PtrToStructure<SYSTEM_PROCESS_INFORMATION>(p);
          int pid = spi.UniqueProcessId.ToInt32();
          int ppid = spi.InheritedFromUniqueProcessId.ToInt32();
          string name = spi.ImageName.Buffer == IntPtr.Zero ? "" : Marshal.PtrToStringUni(spi.ImageName.Buffer, spi.ImageName.Length / 2);
          long createdMs = 0;
          if (spi.CreateTime > 0) createdMs = (spi.CreateTime - 116444736000000000L) / 10000L;
          if (!first) sb.Append(",");
          first = false;
          sb.Append("{\"pid\":").Append(pid).Append(",\"ppid\":").Append(ppid).Append(",\"name\":\"").Append(Esc(name)).Append("\",\"createTime\":").Append(createdMs).Append("}");
          if (spi.NextEntryOffset == 0) break;
          offset += spi.NextEntryOffset;
        }
        sb.Append("]}");
        return sb.ToString();
      }
      return "{\"error\":\"buffer too small\"}";
    } finally {
      Marshal.FreeHGlobal(buf);
    }
  }
  public static string ExePath(int pid) {
    IntPtr handle = OpenProcess(0x1000, false, pid);
    if (handle == IntPtr.Zero) return "";
    try {
      StringBuilder sb = new StringBuilder(1024);
      int size = sb.Capacity;
      if (!QueryFullProcessImageName(handle, 0, sb, ref size)) return "";
      return sb.ToString(0, size);
    } finally {
      CloseHandle(handle);
    }
  }
  public static string Meta(string path) {
    string product = "";
    string signer = "";
    string error = "";
    try {
      FileVersionInfo vi = FileVersionInfo.GetVersionInfo(path);
      product = vi.ProductName == null ? "" : vi.ProductName;
    } catch (Exception ex) { error = ex.Message; }
    try {
      X509Certificate cert = X509Certificate.CreateFromSignedFile(path);
      signer = cert.Subject == null ? "" : cert.Subject;
    } catch (Exception ex) { if (error == "") error = ex.Message; }
    return "{\"productName\":\"" + Esc(product) + "\",\"signer\":\"" + Esc(signer) + "\",\"error\":\"" + Esc(error) + "\"}";
  }
}
'@
Add-Type -TypeDefinition $source -Language CSharp
[Console]::Out.WriteLine('@@READY')
while ($true) {
  $line = [Console]::In.ReadLine()
  if ($line -eq $null) { break }
  if ($line -eq 'QUIT') { break }
  try {
    if ($line -eq 'SAMPLE') {
      [Console]::Out.WriteLine('@@SAMPLE ' + [BmAppProc]::Sample())
    } elseif ($line.StartsWith('EXE ')) {
      $targetPid = [int]$line.Substring(4)
      [Console]::Out.WriteLine('@@EXE ' + [BmAppProc]::ExePath($targetPid))
    } elseif ($line.StartsWith('META ')) {
      $b64 = $line.Substring(5)
      $targetPath = [System.Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($b64))
      $metaJson = [BmAppProc]::Meta($targetPath)
      $sig = Get-AuthenticodeSignature -LiteralPath $targetPath -ErrorAction SilentlyContinue
      if ($sig -ne $null -and $sig.SignerCertificate -ne $null) {
        $signerSubject = [string]$sig.SignerCertificate.Subject
        if ($signerSubject -ne '') {
          $metaObject = $metaJson | ConvertFrom-Json
          $metaObject.signer = $signerSubject
          $metaJson = $metaObject | ConvertTo-Json -Compress -Depth 3
        }
      }
      [Console]::Out.WriteLine('@@META ' + $metaJson)
    } else {
      [Console]::Out.WriteLine('@@ERR unknown command')
    }
  } catch {
    [Console]::Out.WriteLine('@@ERR ' + $_.Exception.Message)
  }
}
`;

export interface WindowsProcessBridgeOptions {
  /** 测试/特殊环境可注入自定义启动器；默认 powershell.exe。 */
  readonly spawnImpl?: typeof spawn;
  readonly requestTimeoutMs?: number;
}

/** 持久 PowerShell 子进程桥：启动一次 C# 助手，之后按行请求（约 1–5ms/次）。 */
export class WindowsProcessBridge {
  private readonly spawnImpl: typeof spawn;
  private readonly requestTimeoutMs: number;
  private child: ChildProcessWithoutNullStreams | undefined;
  private starting: Promise<void> | undefined;
  private buffer = '';
  private stderrTail = '';
  private pending:
    | {
        readonly resolve: (line: string) => void;
        readonly reject: (error: Error) => void;
        readonly timer: NodeJS.Timeout;
      }
    | undefined;
  private queue: Promise<unknown> = Promise.resolve();
  private stopped = false;

  constructor(options: WindowsProcessBridgeOptions = {}) {
    this.spawnImpl = options.spawnImpl ?? spawn;
    this.requestTimeoutMs = options.requestTimeoutMs ?? 5000;
  }

  private onLine(line: string, markReady: () => void): void {
    if (line === '@@READY') {
      markReady();
      return;
    }
    let result: string | undefined;
    let failure: string | undefined;
    if (line.startsWith('@@SAMPLE ')) result = line.slice(9);
    else if (line.startsWith('@@EXE ')) result = line.slice(6);
    else if (line.startsWith('@@META ')) result = line.slice(7);
    else if (line.startsWith('@@ERR ')) failure = line.slice(6);
    if (result === undefined && failure === undefined) return;
    const pending = this.pending;
    this.pending = undefined;
    if (pending === undefined) return;
    clearTimeout(pending.timer);
    if (failure !== undefined) pending.reject(new Error(`进程采样器错误：${failure}`));
    else pending.resolve(result ?? '');
  }

  private failPending(error: Error): void {
    const pending = this.pending;
    this.pending = undefined;
    if (pending !== undefined) {
      clearTimeout(pending.timer);
      pending.reject(error);
    }
  }

  private async ensureStarted(): Promise<void> {
    if (this.child !== undefined) return;
    if (this.starting !== undefined) return this.starting;
    this.stopped = false;
    this.starting = new Promise<void>((resolveStart, rejectStart) => {
      let settled = false;
      const fail = (error: Error): void => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        this.child = undefined;
        this.starting = undefined;
        this.failPending(error);
        rejectStart(error);
      };
      const child = this.spawnImpl(
        'powershell.exe',
        [
          '-NoProfile',
          '-NonInteractive',
          '-ExecutionPolicy',
          'Bypass',
          '-Command',
          POWERSHELL_HELPER_SCRIPT,
        ],
        { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] },
      ) as ChildProcessWithoutNullStreams;
      this.child = child;
      const timer = setTimeout(() => {
        fail(
          new Error(
            `PowerShell 进程采样器启动超时（${this.requestTimeoutMs * 3}ms）；stderr: ${this.stderrTail.trim().slice(0, 300)}`,
          ),
        );
        try {
          child.kill();
        } catch {
          // ignore
        }
      }, this.requestTimeoutMs * 3);
      const markReady = (): void => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        this.starting = undefined;
        resolveStart();
      };
      child.stdout.setEncoding('utf8');
      child.stdout.on('data', (chunk: string) => {
        this.buffer += chunk;
        let newline = this.buffer.indexOf('\n');
        while (newline !== -1) {
          const line = this.buffer.slice(0, newline).replace(/\r$/, '');
          this.buffer = this.buffer.slice(newline + 1);
          this.onLine(line, markReady);
          newline = this.buffer.indexOf('\n');
        }
      });
      child.stderr.setEncoding('utf8');
      child.stderr.on('data', (chunk: string) => {
        this.stderrTail = `${this.stderrTail}${chunk}`.slice(-2000);
      });
      child.once('error', (error: Error) => {
        fail(new Error(`无法启动 PowerShell 进程采样器：${error.message}`));
      });
      child.once('exit', (code: number | null) => {
        const error = new Error(
          `PowerShell 进程采样器已退出（code=${code ?? 'null'}）：${this.stderrTail.trim().slice(0, 300)}`,
        );
        if (!settled) fail(error);
        else this.failPending(error);
        this.child = undefined;
        this.starting = undefined;
      });
      child.stdin.on('error', () => {
        // 写入失败由请求超时或 exit 处理
      });
    });
    try {
      await this.starting;
    } catch (error) {
      this.starting = undefined;
      throw error;
    }
  }

  private async rawRequest(command: string): Promise<string> {
    if (this.stopped) throw new Error('进程采样器已关闭');
    await this.ensureStarted();
    const child = this.child;
    if (child === undefined) throw new Error('进程采样器未就绪');
    return await new Promise<string>((resolve, reject) => {
      const timer = setTimeout(() => {
        if (this.pending?.resolve !== resolve) return;
        this.pending = undefined;
        reject(new Error(`进程采样器请求超时：${command.split(' ')[0]}`));
      }, this.requestTimeoutMs);
      this.pending = { resolve, reject, timer };
      try {
        child.stdin.write(`${command}\n`);
      } catch (error) {
        clearTimeout(timer);
        this.pending = undefined;
        reject(new Error(errorMessage(error)));
      }
    });
  }

  request(command: string): Promise<string> {
    const run = this.queue.then(() => this.rawRequest(command));
    this.queue = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  /** 显式预热：启动 PowerShell 子进程并编译 C# 助手（一次性开销不计入单次采样耗时）。 */
  async start(): Promise<void> {
    await this.ensureStarted();
  }

  async close(): Promise<void> {
    this.stopped = true;
    const child = this.child;
    this.failPending(new Error('进程采样器已关闭'));
    if (child === undefined) return;
    this.child = undefined;
    this.starting = undefined;
    try {
      child.stdin.write('QUIT\n');
    } catch {
      // ignore
    }
    await new Promise<void>((resolve) => {
      let done = false;
      const finish = (): void => {
        if (done) return;
        done = true;
        resolve();
      };
      child.once('exit', finish);
      const timer = setTimeout(() => {
        try {
          child.kill();
        } catch {
          // ignore
        }
        finish();
      }, 500);
      timer.unref();
    });
  }
}

/** Windows 进程采样器：采样耗时只含请求往返，不含常驻子进程启动（首启一次）。 */
export class WindowsProcessSampler implements ProcessSampler {
  constructor(private readonly bridge: WindowsProcessBridge) {}

  async sample(): Promise<ProcessSample> {
    // 首次启动（PowerShell + Add-Type 编译助手）是常驻服务的一次性开销，不计入单次采样耗时；
    // 稳态下每次请求只含 NtQuerySystemInformation 往返（毫秒级，见 AC-A-5）。
    await this.bridge.start();
    const startedAt = performance.now();
    const raw = await this.bridge.request('SAMPLE');
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw) as unknown;
    } catch {
      throw new Error(`进程采样器返回了非法 JSON：${raw.slice(0, 120)}`);
    }
    if (!isRecord(parsed) || !Array.isArray(parsed.processes)) {
      const error =
        isRecord(parsed) && typeof parsed.error === 'string' ? parsed.error : '未知错误';
      throw new Error(`进程采样器失败：${error}`);
    }
    const processes: ProcessInfo[] = [];
    for (const item of parsed.processes) {
      if (!isRecord(item)) continue;
      const pid = item.pid;
      const ppid = item.ppid;
      const name = item.name;
      if (
        typeof pid !== 'number' ||
        !Number.isInteger(pid) ||
        typeof ppid !== 'number' ||
        !Number.isInteger(ppid) ||
        typeof name !== 'string'
      ) {
        continue;
      }
      const createTime =
        typeof item.createTime === 'number' &&
        Number.isFinite(item.createTime) &&
        item.createTime > 0
          ? item.createTime
          : undefined;
      processes.push({
        pid,
        ppid,
        name,
        ...(createTime === undefined ? {} : { createTime }),
      });
    }
    return {
      processes,
      source: 'windows-nt',
      durationMs: Math.max(0, performance.now() - startedAt),
    };
  }

  async executablePath(pid: number): Promise<string | undefined> {
    const raw = await this.bridge.request(`EXE ${pid}`);
    const value = raw.trim();
    return value === '' ? undefined : value;
  }

  async close(): Promise<void> {
    await this.bridge.close();
  }
}

/** 默认 Node 进程终止器：process.kill 在 Windows 上映射为 TerminateProcess，之后复核是否仍存活。 */
export function createNodeProcessKiller(
  options: { readonly verifyDelayMs?: number } = {},
): ProcessKiller {
  const verifyDelayMs = options.verifyDelayMs ?? 80;
  return {
    async kill(pid: number): Promise<ProcessKillOutcome> {
      if (!Number.isInteger(pid) || pid <= 0) {
        return { ok: false, code: 'EINVAL', error: 'pid 非法' };
      }
      try {
        process.kill(pid, 'SIGKILL');
      } catch (error) {
        const code = (error as NodeJS.ErrnoException).code ?? 'UNKNOWN';
        return { ok: false, code, error: errorMessage(error) };
      }
      await new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, verifyDelayMs);
        timer.unref();
      });
      try {
        process.kill(pid, 0);
        return { ok: false, code: 'STILL_RUNNING', error: 'TerminateProcess 后进程仍存活' };
      } catch (error) {
        const code = (error as NodeJS.ErrnoException).code;
        if (code === 'ESRCH') return { ok: true };
        if (code === 'EPERM') {
          return { ok: false, code: 'EPERM', error: '无法确认进程已退出（拒绝访问）' };
        }
        return { ok: true };
      }
    },
  };
}

/** 无采样器平台（非 Windows）的占位实现：明确失败而不是静默成功。 */
export function createUnsupportedProcessSampler(platform = process.platform): ProcessSampler {
  return {
    async sample(): Promise<ProcessSample> {
      throw new Error(`软件禁用的进程采样只在 Windows v1 实现（当前平台：${platform}）`);
    },
  };
}

/**
 * Windows 进程后端：一个持久 PowerShell 子进程同时提供采样、exe 路径与签名元数据；
 * 哈希用 Node crypto 按需计算并缓存。
 */
export function createWindowsProcessBackend(
  options: {
    readonly bridge?: WindowsProcessBridge;
    readonly bridgeOptions?: WindowsProcessBridgeOptions;
  } = {},
): ProcessBackend {
  const bridge = options.bridge ?? new WindowsProcessBridge(options.bridgeOptions);
  const sampler = new WindowsProcessSampler(bridge);
  const cache = new Map<string, AppProcessMetadata>();
  const remember = (key: string, value: AppProcessMetadata): void => {
    if (cache.size >= 512) cache.clear();
    cache.set(key, value);
  };
  const metadataProvider: AppMetadataProvider = async (input, needs) => {
    const exe = input.exe;
    const key = exe ?? input.name;
    const cached = cache.get(key) ?? {};
    let meta: AppProcessMetadata = cached;
    let changed = false;
    if (needs.signer && meta.signer === undefined && exe !== undefined) {
      try {
        const b64 = Buffer.from(exe, 'utf8').toString('base64');
        const raw = await bridge.request(`META ${b64}`);
        const parsed = JSON.parse(raw) as unknown;
        const record = isRecord(parsed) ? parsed : {};
        meta = {
          ...meta,
          ...(cached.productName === undefined && typeof record.productName === 'string'
            ? { productName: record.productName }
            : {}),
          signer: typeof record.signer === 'string' ? record.signer : '',
        };
      } catch {
        meta = { ...meta, signer: '' };
      }
      changed = true;
    }
    if (needs.hash && meta.hash === undefined && exe !== undefined && existsSync(exe)) {
      try {
        const digest = createHash('sha256')
          .update(await readFile(exe))
          .digest('hex');
        meta = { ...meta, hash: digest };
      } catch {
        meta = { ...meta, hash: '' };
      }
      changed = true;
    }
    if (changed) remember(key, meta);
    return meta;
  };
  return {
    sampler,
    metadataProvider,
    close: async () => {
      await bridge.close();
    },
  };
}
