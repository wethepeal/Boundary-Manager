import { useCallback, useState, type ReactNode } from 'react';

export type IconName =
  | 'overview'
  | 'tree'
  | 'generate'
  | 'artifacts'
  | 'alert'
  | 'check'
  | 'copy'
  | 'refresh'
  | 'folder'
  | 'chevron'
  | 'plus'
  | 'trash'
  | 'lock'
  | 'shield'
  | 'clock';

const ICON_PATHS: Record<IconName, ReactNode> = {
  overview: (
    <>
      <rect x="3" y="3" width="7" height="7" rx="1.5" />
      <rect x="14" y="3" width="7" height="7" rx="1.5" />
      <rect x="3" y="14" width="7" height="7" rx="1.5" />
      <rect x="14" y="14" width="7" height="7" rx="1.5" />
    </>
  ),
  tree: (
    <>
      <path d="M5 4v16" />
      <path d="M5 8h7l3 3" />
      <path d="M5 15h9" />
      <rect x="15" y="9" width="5" height="4" rx="1" />
      <rect x="14" y="13" width="6" height="4" rx="1" />
    </>
  ),
  generate: (
    <>
      <path d="M12 3v12" />
      <path d="m7 10 5 5 5-5" />
      <path d="M4 20h16" />
    </>
  ),
  artifacts: (
    <>
      <path d="m12 3 8 4.5v9L12 21l-8-4.5v-9z" />
      <path d="m4 7.5 8 4.5 8-4.5" />
      <path d="M12 12v9" />
    </>
  ),
  alert: (
    <>
      <path d="M12 3 2.8 19.5h18.4z" />
      <path d="M12 9v4.5" />
      <circle cx="12" cy="16.5" r=".7" fill="currentColor" stroke="none" />
    </>
  ),
  check: <path d="m4.5 12.5 5 5 10-11" />,
  copy: (
    <>
      <rect x="8" y="8" width="11" height="12" rx="2" />
      <path d="M16 8V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v9a2 2 0 0 0 2 2h2" />
    </>
  ),
  refresh: (
    <>
      <path d="M20 11a8 8 0 0 0-14.5-4.5L4 8" />
      <path d="M4 4v4h4" />
      <path d="M4 13a8 8 0 0 0 14.5 4.5L20 16" />
      <path d="M20 20v-4h-4" />
    </>
  ),
  folder: (
    <path d="M3.5 7a2 2 0 0 1 2-2h4l2 2h7a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2h-13a2 2 0 0 1-2-2z" />
  ),
  chevron: <path d="m9 5 7 7-7 7" />,
  plus: (
    <>
      <path d="M12 5v14" />
      <path d="M5 12h14" />
    </>
  ),
  trash: (
    <>
      <path d="M4 7h16" />
      <path d="M9 7V5h6v2" />
      <path d="M6 7l1 13h10l1-13" />
      <path d="M10 11v5M14 11v5" />
    </>
  ),
  lock: (
    <>
      <rect x="4" y="10" width="16" height="10" rx="2" />
      <path d="M8 10V7a4 4 0 0 1 8 0v3" />
      <circle cx="12" cy="15" r="1" fill="currentColor" stroke="none" />
    </>
  ),
  shield: (
    <>
      <path d="M12 3 20 6v6c0 5-3.5 7.8-8 9-4.5-1.2-8-4-8-9V6z" />
      <path d="m8.5 12 2.5 2.5 4.5-5" />
    </>
  ),
  clock: (
    <>
      <circle cx="12" cy="12" r="9" />
      <path d="M12 7v5l3.5 2" />
    </>
  ),
};

export function Icon({
  name,
  size = 18,
  className,
}: {
  readonly name: IconName;
  readonly size?: number;
  readonly className?: string;
}) {
  return (
    <svg
      className={className}
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.7"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
    >
      {ICON_PATHS[name]}
    </svg>
  );
}

export function StatusBadge({
  tone,
  children,
}: {
  readonly tone: 'ok' | 'warn' | 'danger' | 'neutral' | 'info';
  readonly children: ReactNode;
}) {
  return <span className={`bm-badge bm-badge--${tone}`}>{children}</span>;
}

export function CopyButton({
  value,
  label = '复制',
}: {
  readonly value: string;
  readonly label?: string;
}) {
  const [state, setState] = useState<'idle' | 'copied' | 'error'>('idle');
  const copy = useCallback(async () => {
    try {
      if (navigator.clipboard !== undefined) {
        await navigator.clipboard.writeText(value);
      } else {
        const textarea = document.createElement('textarea');
        textarea.value = value;
        textarea.style.position = 'fixed';
        textarea.style.opacity = '0';
        document.body.appendChild(textarea);
        textarea.select();
        document.execCommand('copy');
        textarea.remove();
      }
      setState('copied');
      window.setTimeout(() => setState('idle'), 1800);
    } catch {
      setState('error');
      window.setTimeout(() => setState('idle'), 2400);
    }
  }, [value]);
  return (
    <button
      type="button"
      className="bm-button bm-button--ghost bm-button--small"
      onClick={() => void copy()}
    >
      <Icon name={state === 'copied' ? 'check' : 'copy'} size={15} />
      {state === 'copied' ? '已复制' : state === 'error' ? '复制失败' : label}
    </button>
  );
}

export function InlineError({ children }: { readonly children: ReactNode }) {
  return (
    <div className="bm-error" role="alert">
      <Icon name="alert" size={16} />
      <div>{children}</div>
    </div>
  );
}

export function LoadingLine({ children }: { readonly children: ReactNode }) {
  return (
    <div className="bm-loading" role="status" aria-live="polite">
      <span className="bm-loading-dot" aria-hidden="true" />
      {children}
    </div>
  );
}
