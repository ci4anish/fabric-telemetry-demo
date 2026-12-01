import { Inject, Injectable } from '@nestjs/common';
import type { MachineDto, TimelineDto } from '@steelview/shared';
import { CLOCK, type Clock } from '../clock';
import { badRequest } from '../http/errors';
import { SitesService } from '../sites/sites.service';
import { buildTimeline, type Timeline, type TimelineConfig } from './build-timeline';
import { timelineDto } from './serialize';
import { TelemetryRepository } from './telemetry.repository';

/** A machine is stale, and a silence a gap, after 3 missed heartbeats (PRD 2.3, 3.1). */
export const MISSED_HEARTBEATS = 3;

export const timelineConfig = (
  m: Pick<MachineDto, 'heartbeat_interval_s' | 'max_parts_per_minute'>,
): TimelineConfig => ({
  gapThresholdMs: MISSED_HEARTBEATS * m.heartbeat_interval_s * 1000,
  maxPartsPerMinute: m.max_parts_per_minute,
});

@Injectable()
export class TimelineService {
  constructor(
    private readonly repo: TelemetryRepository,
    private readonly sites: SitesService,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  /** buildTimeline over [from, to) for one machine: fetch ordered events, then the pure function. */
  async build(siteId: string, machine: MachineDto, from: Date, to: Date): Promise<Timeline> {
    const inputs = await this.repo.timelineInputs(siteId, machine.machine_id, from, to);
    return buildTimeline(
      {
        machine_id: machine.machine_id,
        from,
        to,
        baseline: inputs.baseline,
        initialState: inputs.initialState,
        lastBefore: inputs.lastBefore,
        holeBeforeFromMs: inputs.holeBeforeFromMs,
      },
      inputs.events,
      timelineConfig(machine),
    );
  }

  /**
   * Default range: the last 24 h, ending 1 min after now, because ingest accepts observed_at up to
   * 1 min ahead and nothing stored should fall outside the default view.
   */
  async timeline(
    siteId: string,
    machineId: string,
    from?: string,
    to?: string,
  ): Promise<TimelineDto> {
    const end = to ? new Date(to) : new Date(this.clock.now().getTime() + 60_000);
    const start = from ? new Date(from) : new Date(end.getTime() - 24 * 3600_000);
    // e.g. `from` in the future with the default `to` (QA P2-10): an empty or inverted range is a
    // mistake in the request, not an empty timeline
    if (start.getTime() >= end.getTime())
      throw badRequest(
        'INVALID_RANGE',
        `from (${start.toISOString()}) must be before to (${end.toISOString()})`,
      );
    const machine = await this.sites.getMachine(siteId, machineId);
    const [tl, receipts] = await Promise.all([
      this.build(siteId, machine, start, end),
      this.repo.receiptCounts(siteId, machineId),
    ]);
    return timelineDto(siteId, tl, receipts);
  }
}
