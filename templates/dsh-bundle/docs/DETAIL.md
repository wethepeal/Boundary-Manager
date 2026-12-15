![Boundary Manager shield protecting a directory tree](preview.svg)

## What it does

Boundary Shield checks DSH tool calls (read, write, edit, apply_patch, glob, grep, bash/pwsh, web_fetch/web_search, Playwright MCP browser navigate/tabs with URL and computer use) against the guard rules, URL rules and ExecAllowlist in its signed local policy snapshot.

- A denial names the matched rule id; read-only and write permissions follow the 0-7 r/w/e model.
- A level-0 read is denied; other level-0 operations can cancel the current turn.
- File paths are resolved through symlinks, 8.3 short names and Windows case normalization before matching.
- Executable entries registered as shells or runtimes are marked `isShell: true` and require explicit confirmation; evidence bundles call out that arbitrary execution is open.
- Results returned by tools are scanned for common credential patterns and redacted before reaching the model.
- Browser URL rules follow Playwright MCP navigate/new-tab URLs at the tool layer; deeper browser checks (payment forms, redirect chains, outbound uploads) require the daemon CDP bridge, and without it render as degraded.
- Decisions are reported to the local daemon audit hash chain. If the daemon is unavailable, events spool locally and replay after recovery.

## Limits

- Shell commands are inferred from command text only. This plugin does not replace the DSH file sandbox.
- Direct file reads inside a shell, Python/Node child processes, encoded payloads and third-party CLIs are known gaps (see `declaration.json` in evidence bundles).
- `cua/operation-prepare` in DSH 0.3.0 is an observation event whose listener rejection does not prevent the operation; CUA is strongly gated at `tools/pre-execute`, with best-effort cancellation at prepare/submit.
- A missing/invalid device key or snapshot fails closed. The HMAC verification key stays in the local daemon data directory and is never shipped in this bundle.

## Disable

Disable or remove “Boundary Shield” in DSH Plugins, or run the rollback command printed by `install.ps1`. Removing the plugin does not delete audit data.
