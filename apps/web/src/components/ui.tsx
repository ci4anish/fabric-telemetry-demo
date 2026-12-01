import type { Freshness, MachineState } from '@steelview/shared';
import type { ReactNode } from 'react';

export const cx = (...xs: (string | false | null | undefined)[]) => xs.filter(Boolean).join(' ');

const PILL =
  'inline-flex items-center rounded-full px-2 py-[3px] font-mono text-[11px] font-semibold whitespace-nowrap';

const STATE_STYLE: Record<MachineState, string> = {
  RUNNING: 'bg-live-bg text-live-ink',
  IDLE: 'bg-idle-bg text-idle-ink',
  STOPPED: 'bg-stale-bg text-stale-ink',
  UNAVAILABLE: 'bg-unavail-bg text-unavail-ink',
};

/** Last known state; greyed and dashed when the machine is not live (PRD 3.1, 9.1). */
export function StatePill({
  state,
  lastKnown,
}: {
  state: MachineState | null;
  lastKnown?: boolean;
}) {
  if (!state) return <span className="text-sm text-faint">—</span>;
  return (
    <span
      className={cx(
        PILL,
        lastKnown
          ? 'border border-dashed border-[#b8bfc9] bg-[#f1f3f5] text-[#5b6472]'
          : STATE_STYLE[state],
      )}
      title={lastKnown ? 'last known state' : undefined}
    >
      {state}
    </span>
  );
}

export function FreshnessPill({ freshness }: { freshness: Freshness }) {
  const style =
    freshness === 'LIVE'
      ? 'border border-live bg-white text-live-ink'
      : freshness === 'STALE'
        ? 'border border-stale-soft bg-stale-bg text-stale-ink'
        : 'border border-line bg-panel text-muted';
  return <span className={cx(PILL, style)}>{freshness}</span>;
}

export function Panel({
  title,
  aside,
  children,
  tone,
}: {
  title: ReactNode;
  aside?: ReactNode;
  children: ReactNode;
  tone?: 'warn';
}) {
  return (
    <section
      className={cx(
        'flex min-w-0 flex-col gap-2 rounded-[10px] p-3',
        tone === 'warn'
          ? 'border-2 border-stale-soft bg-stale-wash'
          : 'border border-line bg-white',
      )}
    >
      <div className="flex items-baseline justify-between gap-2">
        <h2 className="m-0 text-[13px] font-semibold">{title}</h2>
        {aside}
      </div>
      {children}
    </section>
  );
}

export function Button({
  children,
  onClick,
  variant = 'plain',
  disabled,
  type = 'button',
  pressed,
  className,
}: {
  children: ReactNode;
  onClick?: () => void;
  variant?: 'plain' | 'dark' | 'danger' | 'floor';
  disabled?: boolean;
  type?: 'button' | 'submit';
  pressed?: boolean;
  className?: string;
}) {
  const styles = {
    plain: 'border-[#c9ced6] bg-white text-ink',
    dark: 'border-ink bg-ink text-white',
    danger: 'border-stale bg-white text-[#9a3412]',
    floor: 'border-floor-btn bg-white text-ink',
  }[variant];
  return (
    <button
      type={type}
      onClick={onClick}
      disabled={disabled}
      aria-pressed={pressed}
      className={cx(
        'inline-flex min-h-9 cursor-pointer items-center gap-2 rounded-lg border px-2.5 text-xs font-semibold disabled:cursor-not-allowed disabled:opacity-50',
        styles,
        className,
      )}
    >
      {children}
    </button>
  );
}
