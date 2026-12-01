import { Inject, Injectable } from '@nestjs/common';
import type { MachineDto, MachineStatusDto, ReconciliationDto } from '@steelview/shared';
import { CLOCK, type Clock } from '../clock';
import { SessionsService, type SessionRow } from '../sessions/sessions.service';
import { SitesService } from '../sites/sites.service';
import {
  attribute,
  partsBySession,
  reconciliationItems,
  sortReconciliation,
  type AttributedSegment,
} from '../telemetry/attribution';
import { MachineStatusService } from '../telemetry/machine-status.service';
import { TimelineService } from '../telemetry/timeline.service';

/** Ingest accepts observed_at up to 1 min ahead; windows ending "now" end here. */
const AHEAD_MS = 60_000;
export const RECONCILIATION_WINDOW_MS = 24 * 3600_000;
export const FORGOTTEN_SESSION_MS = 12 * 3600_000;

/**
 * Production read models, computed at read time from events and sessions (PRD 4): parts per
 * session and operation, the reconciliation list, and the machine rows of the live list.
 */
@Injectable()
export class ProductionService {
  constructor(
    @Inject(CLOCK) private readonly clock: Clock,
    private readonly sites: SitesService,
    private readonly sessions: SessionsService,
    private readonly timelines: TimelineService,
    private readonly status: MachineStatusService,
  ) {}

  private horizon(): Date {
    return new Date(this.clock.now().getTime() + AHEAD_MS);
  }

  /** buildTimeline once over [from, to) for the machine, then the time join with the given sessions. */
  async attributed(
    siteId: string,
    machine: MachineDto,
    from: Date,
    to: Date,
    sessions: SessionRow[],
  ): Promise<AttributedSegment[]> {
    const tl = await this.timelines.build(siteId, machine, from, to);
    return attribute(tl.segments, sessions);
  }

  /** Parts counted per session for the given sessions (all on one site), keyed by session id. */
  async countedBySession(siteId: string, sessions: SessionRow[]): Promise<Map<string, number>> {
    const out = new Map<string, number>();
    const byMachine = new Map<string, SessionRow[]>();
    for (const s of sessions)
      byMachine.set(s.machine_id, [...(byMachine.get(s.machine_id) ?? []), s]);
    const horizon = this.horizon();
    await Promise.all(
      [...byMachine].map(async ([machineId, list]) => {
        const machine = await this.sites.getMachine(siteId, machineId);
        const from = new Date(Math.min(...list.map((s) => s.opened_at.getTime())));
        const to = new Date(Math.max(...list.map((s) => (s.closed_at ?? horizon).getTime())));
        for (const [id, parts] of partsBySession(
          await this.attributed(siteId, machine, from, to, list),
        ))
          out.set(id, parts);
      }),
    );
    for (const s of sessions) if (!out.has(s.session_id)) out.set(s.session_id, 0);
    return out;
  }

  /** counted(operation) = Σ over its sessions (PRD 4.2). */
  async countedForOperation(
    siteId: string,
    operationId: string,
  ): Promise<{ counted: number; sessions: SessionRow[] }> {
    const sessions = await this.sessions.ofOperation(siteId, operationId);
    const bySession = await this.countedBySession(siteId, sessions);
    return { counted: [...bySession.values()].reduce((a, b) => a + b, 0), sessions };
  }

  /**
   * The read-only reconciliation list for the last 24 h (PRD 4.2): one buildTimeline per machine
   * over the window, the same attribution as the counts, no-session intervals first.
   * `confirmed_so_far_pcs` is filled from operation confirmations (step 4.4).
   */
  async reconciliation(
    siteId: string,
    confirmedByOperation?: Map<string, number>,
  ): Promise<ReconciliationDto> {
    const machines = await this.sites.listMachines(siteId);
    const to = this.horizon();
    const from = new Date(this.clock.now().getTime() - RECONCILIATION_WINDOW_MS);
    const sessions = await this.sessions.overlapping(siteId, from, to);
    const lists = await Promise.all(
      machines.map(async (m) =>
        reconciliationItems(
          m.machine_id,
          await this.attributed(
            siteId,
            m,
            from,
            to,
            sessions.filter((s) => s.machine_id === m.machine_id),
          ),
        ),
      ),
    );
    const items = sortReconciliation(lists.flat()).map((item) => {
      const op = item.session?.operation_id;
      return op && confirmedByOperation
        ? { ...item, confirmed_so_far_pcs: confirmedByOperation.get(op) ?? 0 }
        : item;
    });
    return { site_id: siteId, from: from.toISOString(), to: to.toISOString(), items };
  }

  /** The live list's machine rows: status (3.3) plus the open session with its parts (PRD 9.1). */
  async machineRows(siteId: string): Promise<MachineStatusDto[]> {
    const [rows, open] = await Promise.all([
      this.status.forSite(siteId),
      this.sessions.openOnSite(siteId),
    ]);
    const counted = await this.countedBySession(siteId, open);
    const now = this.clock.now().getTime();
    return rows.map((row) => {
      const s = open.find((o) => o.machine_id === row.machine_id);
      if (!s) return { ...row, session: null };
      return {
        ...row,
        session: {
          session_id: s.session_id,
          operation_id: s.operation_id,
          job_id: s.job_id,
          op_no: s.op_no,
          operator_id: s.operator_id,
          operator_name: s.operator_name,
          opened_at: s.opened_at.toISOString(),
          open_over_12h: now - s.opened_at.getTime() > FORGOTTEN_SESSION_MS,
          parts_counted: counted.get(s.session_id) ?? 0,
          possibly_incomplete: row.freshness !== 'LIVE',
        },
      };
    });
  }
}
