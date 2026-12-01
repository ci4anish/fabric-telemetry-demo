import { useQuery } from '@tanstack/react-query';
import type { SiteDto } from '@steelview/shared';
import { LayoutGroup } from 'motion/react';
import { useRef, useState } from 'react';
import { getJson, HttpError } from '../api';
import { useLiveSite, useRows, type ConnectionStatus } from '../live';
import { navigate } from '../router';
import { useSimulation } from '../simulation-store';
import { ApiStrip } from './ApiStrip';
import { PacketLayer } from './PacketLayer';
import { ProductColumn } from './ProductColumn';
import { SimulatorColumn } from './SimulatorColumn';
import { Button, cx } from './ui';

/** The simulator starts collapsed on narrow screens, so the product takes the width (plan 8.1). */
const WIDE = 1100;

export function SitePage({ siteId }: { siteId: string }) {
  const site = useQuery({
    queryKey: ['site', siteId],
    queryFn: () => getJson<SiteDto>(`/v1/sites/${siteId}`),
    retry: false,
  });
  const live = useLiveSite(siteId);
  const rows = useRows(live);
  const { sim, state } = useSimulation(siteId);
  const [showSim, setShowSim] = useState(() => window.innerWidth >= WIDE);
  const [expanded, setExpanded] = useState<{ machine: string; height: number } | null>(null);
  const stage = useRef<HTMLDivElement>(null);

  if (site.error instanceof HttpError && site.error.status === 404) {
    return (
      <Shell siteId={siteId} status={null}>
        <div className="rounded-xl border border-line bg-white p-6">
          <h2 className="m-0 text-lg font-semibold">Site {siteId} does not exist</h2>
          <p className="text-sm text-muted">
            The link may be mistyped, or the site belongs to another database.
          </p>
          <Button variant="dark" onClick={() => navigate('/')}>
            Start a new factory
          </Button>
        </div>
      </Shell>
    );
  }

  const simulating = sim && state;
  return (
    <Shell siteId={siteId} status={live.status}>
      <RunBar
        siteId={siteId}
        scenario={site.data?.scenario}
        state={state}
        onSpeed={(s) => sim?.setSpeed(s)}
        onStop={() => sim?.stop()}
        showSim={showSim}
        onToggleSim={() => setShowSim((v) => !v)}
      />
      {live.status === 'lost' && (
        <div
          role="alert"
          className="rounded-lg border border-stale-soft bg-stale-bg px-3 py-2 text-[13px] font-semibold text-stale-ink"
        >
          Reconnecting… everything on this page may be stale.
        </div>
      )}
      {!simulating && (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-line bg-white px-3 py-2 text-[13px] text-ink-2">
          <span>
            This tab is not running a simulation. You see what the server knows about{' '}
            <span className="font-mono">{siteId}</span>: with nothing sending, its machines turn{' '}
            <b>STALE</b> 30 s after their last event.
          </span>
          <Button variant="dark" onClick={() => navigate('/')}>
            Start new
          </Button>
        </div>
      )}
      {/* side by side from 768 px; below that the simulator stacks above the product */}
      <LayoutGroup>
        <div
          ref={stage}
          className="relative flex flex-col gap-3 md:flex-row md:items-stretch md:gap-0"
        >
          {simulating && showSim && (
            <>
              <SimulatorColumn sim={sim} state={state} expanded={expanded} />
              <ApiStrip state={state} expanded={expanded} />
            </>
          )}
          <ProductColumn
            siteId={siteId}
            live={live}
            rows={rows}
            joined={Boolean(simulating && showSim)}
            onExpandedChange={setExpanded}
          />
          {simulating && showSim && <PacketLayer state={state} container={stage} />}
        </div>
      </LayoutGroup>
    </Shell>
  );
}

function Shell({
  siteId,
  status,
  children,
}: {
  siteId: string;
  status: ConnectionStatus | null;
  children: React.ReactNode;
}) {
  return (
    <div className="flex min-h-screen flex-col gap-3.5 bg-page px-3 pt-5 pb-6 font-sans text-ink sm:px-6">
      <header className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-baseline gap-3">
          <a
            href="/"
            onClick={(e) => (e.preventDefault(), navigate('/'))}
            className="text-[13px] font-semibold tracking-[.08em] text-muted uppercase no-underline"
          >
            Steelview
          </a>
          <h1 className="m-0 text-2xl font-bold">Machines</h1>
          <span className="font-mono text-[13px] text-muted">site {siteId}</span>
        </div>
        {status && <ConnectionPill status={status} />}
      </header>
      {children}
    </div>
  );
}

function ConnectionPill({ status }: { status: ConnectionStatus }) {
  const label = {
    connecting: 'Connecting…',
    open: 'Live updates connected',
    lost: 'Live updates lost, reconnecting',
  }[status];
  return (
    <span
      className="inline-flex min-h-10 items-center gap-2 rounded-lg border border-line bg-white px-3 text-[13px]"
      aria-live="polite"
    >
      <span
        className={cx(
          'h-2.5 w-2.5 rounded-full',
          status === 'open' ? 'bg-live' : status === 'lost' ? 'bg-stale' : 'bg-faint',
        )}
      />
      {label}
    </span>
  );
}

function RunBar(props: {
  siteId: string;
  scenario: string | undefined;
  state: ReturnType<typeof useSimulation>['state'];
  onSpeed: (s: number) => void;
  onStop: () => void;
  showSim: boolean;
  onToggleSim: () => void;
}) {
  const { state } = props;
  if (!state) return null;
  const running = state.status === 'running';
  return (
    <div className="flex flex-wrap items-center gap-2 rounded-lg border border-floor-line bg-floor px-3 py-2 text-[13px]">
      <span className="font-semibold text-floor-ink">Simulating here</span>
      <span className="font-mono text-muted">
        {props.siteId} · {props.scenario === 'brief_fixture' ? 'Brief fixture' : 'Normal shift'}
      </span>
      <span
        className={cx(
          'rounded-full px-2 py-0.5 font-mono text-[11px] font-semibold',
          running ? 'bg-live-bg text-live-ink' : 'bg-dup-bg text-ink-2',
        )}
      >
        {state.status}
      </span>
      <span className="grow" />
      {running && (
        <>
          <Button
            variant={state.speed === 1 ? 'dark' : 'floor'}
            pressed={state.speed === 1}
            onClick={() => props.onSpeed(1)}
          >
            Real pace
          </Button>
          <Button
            variant={state.speed === 60 ? 'dark' : 'floor'}
            pressed={state.speed === 60}
            onClick={() => props.onSpeed(60)}
          >
            Fast ×60
          </Button>
          <Button variant="danger" onClick={props.onStop}>
            Stop
          </Button>
        </>
      )}
      {!running && (
        <Button variant="dark" onClick={() => navigate('/')}>
          Start new
        </Button>
      )}
      <Button variant="floor" onClick={props.onToggleSim} pressed={!props.showSim}>
        {props.showSim ? 'Hide simulator' : 'Show simulator'}
      </Button>
    </div>
  );
}
