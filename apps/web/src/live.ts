import type {
  IngestRowDto,
  JobProgressDto,
  LiveChanges,
  LiveRow,
  LiveSnapshot,
  MachineStatusDto,
  ReconciliationRowDto,
} from '@steelview/shared';
import { useEffect, useMemo, useState } from 'react';

export type ConnectionStatus = 'connecting' | 'open' | 'lost';

export interface LiveSite {
  status: ConnectionStatus;
  /** Server time of the latest message (for ages). */
  serverAt: string | null;
  rows: Map<string, LiveRow>;
  /** Per row key: how many times the server changed it (drives the flash). */
  versions: Map<string, number>;
  received: boolean;
}

const EMPTY: LiveSite = {
  status: 'connecting',
  serverAt: null,
  rows: new Map(),
  versions: new Map(),
  received: false,
};

/** No heartbeat for this long means the stream is gone even if the browser has not noticed. */
const SILENCE_MS = 7000;
/** After this long without any message, a fresh connection is opened. */
const RECONNECT_MS = 10_000;

/**
 * The product column's only source (PRD 9.1): the site's SSE stream. A snapshot replaces
 * everything; `changes` replace the rows they carry. EventSource reconnects by itself, and the
 * server sends a fresh snapshot to every new connection.
 */
export function useLiveSite(siteId: string): LiveSite {
  const [state, setState] = useState<LiveSite>(EMPTY);

  useEffect(() => {
    setState(EMPTY);
    let source: EventSource | null = null;
    let lastMessage = Date.now();
    const touch = () => {
      lastMessage = Date.now();
    };
    const lost = () => setState((s) => (s.status === 'lost' ? s : { ...s, status: 'lost' }));

    // EventSource retries on its own after a network error, but gives up for good when a retry gets
    // a non-stream answer (e.g. while the server restarts); then, or after a long silence, a new one
    // is opened. Every new connection starts with a fresh snapshot from the server.
    const connect = () => {
      source?.close();
      lastMessage = Date.now();
      const es = new EventSource(`/v1/sites/${siteId}/stream`);
      source = es;
      es.onopen = () => {
        touch();
        setState((s) => ({ ...s, status: 'open' }));
      };
      es.onerror = lost;
      es.addEventListener('snapshot', (e) => {
        touch();
        const data = JSON.parse((e as MessageEvent<string>).data) as LiveSnapshot;
        setState((s) => {
          const versions = new Map(s.versions);
          for (const k of Object.keys(data.rows)) {
            if (JSON.stringify(s.rows.get(k)) !== JSON.stringify(data.rows[k]))
              versions.set(k, (versions.get(k) ?? 0) + 1);
          }
          return {
            status: 'open',
            serverAt: data.at,
            rows: new Map(Object.entries(data.rows)),
            versions,
            received: true,
          };
        });
      });
      es.addEventListener('changes', (e) => {
        touch();
        const data = JSON.parse((e as MessageEvent<string>).data) as LiveChanges;
        setState((s) => {
          const rows = new Map(s.rows);
          const versions = new Map(s.versions);
          for (const [k, v] of Object.entries(data.rows)) {
            rows.set(k, v);
            versions.set(k, (versions.get(k) ?? 0) + 1);
          }
          for (const k of data.removed) rows.delete(k);
          return { ...s, status: 'open', serverAt: data.at, rows, versions };
        });
      });
      es.addEventListener('heartbeat', (e) => {
        touch();
        const data = JSON.parse((e as MessageEvent<string>).data) as { at: string };
        setState((s) =>
          s.status === 'open' && s.serverAt === data.at
            ? s
            : { ...s, status: 'open', serverAt: data.at },
        );
      });
    };
    connect();

    const watchdog = window.setInterval(() => {
      const silent = Date.now() - lastMessage;
      if (silent > SILENCE_MS) lost();
      if (source?.readyState === EventSource.CLOSED || silent > RECONNECT_MS) connect();
    }, 1000);
    return () => {
      window.clearInterval(watchdog);
      source?.close();
    };
  }, [siteId]);

  return state;
}

/** Typed views of the rows. */
export function useRows(live: LiveSite) {
  return useMemo(() => {
    const machines: MachineStatusDto[] = [];
    const jobs: JobProgressDto[] = [];
    for (const [k, v] of live.rows) {
      if (k.startsWith('machine:')) machines.push(v as MachineStatusDto);
      else if (k.startsWith('job:')) jobs.push(v as JobProgressDto);
    }
    machines.sort((a, b) => a.machine_id.localeCompare(b.machine_id));
    jobs.sort((a, b) => a.job_id.localeCompare(b.job_id, undefined, { numeric: true }));
    return {
      machines,
      jobs,
      ingest: live.rows.get('ingest') as IngestRowDto | undefined,
      reconciliation: live.rows.get('reconciliation') as ReconciliationRowDto | undefined,
    };
  }, [live.rows]);
}
