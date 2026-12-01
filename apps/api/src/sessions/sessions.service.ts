import { Inject, Injectable } from '@nestjs/common';
import type { OpenSessionRequest, OpenSessionResponse, SessionDto } from '@steelview/shared';
import { and, asc, eq, isNull, sql } from 'drizzle-orm';
import { CLOCK, type Clock } from '../clock';
import { DB, type Db } from '../db/database.module';
import { machines, operations, operators, sessions } from '../db/schema';
import { conflict, EXCLUSION_VIOLATION, notFound, pgCode, UNIQUE_VIOLATION } from '../http/errors';
import { JobsService } from '../jobs/jobs.service';
import { SitesService } from '../sites/sites.service';

type Tx = Parameters<Parameters<Db['transaction']>[0]>[0];

const sessionColumns = {
  session_id: sessions.session_id,
  site_id: sessions.site_id,
  machine_id: sessions.machine_id,
  operation_id: sessions.operation_id,
  job_id: operations.job_id,
  op_no: operations.op_no,
  operator_id: sessions.operator_id,
  operator_name: operators.name,
  opened_at: sessions.opened_at,
  closed_at: sessions.closed_at,
  closed_by: sessions.closed_by,
  close_reason: sessions.close_reason,
};

export type SessionRow = {
  session_id: string;
  site_id: string;
  machine_id: string;
  operation_id: string;
  job_id: string;
  op_no: number;
  operator_id: string;
  operator_name: string;
  opened_at: Date;
  closed_at: Date | null;
  closed_by: string | null;
  close_reason: string | null;
};

export const sessionDto = (r: SessionRow): SessionDto => ({
  ...r,
  opened_at: r.opened_at.toISOString(),
  closed_at: r.closed_at?.toISOString() ?? null,
  close_reason: r.close_reason as SessionDto['close_reason'],
});

@Injectable()
export class SessionsService {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(CLOCK) private readonly clock: Clock,
    private readonly sites: SitesService,
    private readonly jobs: JobsService,
  ) {}

  async registerOperators(
    siteId: string,
    input: { operator_id: string; name: string; badge_code: string }[],
  ) {
    await this.sites.getSite(siteId);
    try {
      return await this.db
        .insert(operators)
        .values(input.map((o) => ({ ...o, site_id: siteId })))
        .returning();
    } catch (err) {
      if (pgCode(err) === UNIQUE_VIOLATION)
        throw conflict('OPERATOR_EXISTS', 'operator id or badge already registered on this site');
      throw err;
    }
  }

  private select(tx: Db | Tx) {
    return tx
      .select(sessionColumns)
      .from(sessions)
      .innerJoin(operations, eq(operations.operation_id, sessions.operation_id))
      .innerJoin(
        operators,
        and(
          eq(operators.site_id, sessions.site_id),
          eq(operators.operator_id, sessions.operator_id),
        ),
      );
  }

  /**
   * Opens a session (PRD 4.3). Same machine, operation and operator as the open session → that
   * session (200, nothing changes). Otherwise the open session is closed at the scan time
   * (`replaced_by_new_scan`, closed_by = the scanning operator) and a new one opens (201).
   * The machine row is locked first, so parallel scans on one machine are serialised.
   */
  async open(req: OpenSessionRequest): Promise<{ created: boolean; body: OpenSessionResponse }> {
    await this.sites.getMachine(req.site_id, req.machine_id);
    const op = await this.jobs.getOperation(req.site_id, req.job_id, req.op_no);
    const [operator] = await this.db
      .select()
      .from(operators)
      .where(and(eq(operators.site_id, req.site_id), eq(operators.operator_id, req.operator_id)));
    if (!operator)
      throw notFound(
        'OPERATOR_NOT_FOUND',
        `operator ${req.operator_id} is not registered on site ${req.site_id}`,
      );

    try {
      return await this.db.transaction(async (tx) => {
        await tx.execute(
          sql`SELECT 1 FROM ${machines} WHERE ${machines.site_id} = ${req.site_id} AND ${machines.machine_id} = ${req.machine_id} FOR UPDATE`,
        );
        const now = this.clock.now();
        const [current] = await this.select(tx).where(
          and(
            eq(sessions.site_id, req.site_id),
            eq(sessions.machine_id, req.machine_id),
            isNull(sessions.closed_at),
          ),
        );
        if (
          current &&
          current.operation_id === op.operation_id &&
          current.operator_id === req.operator_id
        ) {
          return { created: false, body: { session: sessionDto(current), closed_previous: null } };
        }
        let closedPrevious: SessionDto | null = null;
        if (current) {
          await tx
            .update(sessions)
            .set({
              closed_at: now,
              closed_by: req.operator_id,
              close_reason: 'replaced_by_new_scan',
            })
            .where(eq(sessions.session_id, current.session_id));
          closedPrevious = sessionDto({
            ...current,
            closed_at: now,
            closed_by: req.operator_id,
            close_reason: 'replaced_by_new_scan',
          });
        }
        const [inserted] = await tx
          .insert(sessions)
          .values({
            site_id: req.site_id,
            machine_id: req.machine_id,
            operation_id: op.operation_id,
            operator_id: req.operator_id,
            opened_at: now,
          })
          .returning({ session_id: sessions.session_id });
        const [session] = await this.select(tx).where(
          eq(sessions.session_id, inserted!.session_id),
        );
        return {
          created: true,
          body: { session: sessionDto(session!), closed_previous: closedPrevious },
        };
      });
    } catch (err) {
      // Unreachable while the machine lock is held; the database still has the last word.
      if (pgCode(err) === EXCLUSION_VIOLATION)
        throw conflict('SESSION_OVERLAP', 'another session is open on this machine');
      throw err;
    }
  }

  /** Closes at server time. Closing an already closed session returns it unchanged. */
  async close(
    sessionId: string,
    closedBy: string,
    reason: 'operator' | 'supervisor',
  ): Promise<{ session: SessionDto; already_closed: boolean }> {
    return this.db.transaction(async (tx) => {
      const locked = await tx.execute(
        sql`SELECT 1 FROM ${sessions} WHERE ${sessions.session_id} = ${sessionId} FOR UPDATE`,
      );
      if (locked.rows.length === 0)
        throw notFound('SESSION_NOT_FOUND', `session ${sessionId} does not exist`);
      const [current] = await this.select(tx).where(eq(sessions.session_id, sessionId));
      if (current!.closed_at) return { session: sessionDto(current!), already_closed: true };
      const now = this.clock.now();
      await tx
        .update(sessions)
        .set({ closed_at: now, closed_by: closedBy, close_reason: reason })
        .where(eq(sessions.session_id, sessionId));
      return {
        session: sessionDto({
          ...current!,
          closed_at: now,
          closed_by: closedBy,
          close_reason: reason,
        }),
        already_closed: false,
      };
    });
  }

  async get(sessionId: string): Promise<SessionDto> {
    const [row] = await this.select(this.db).where(eq(sessions.session_id, sessionId));
    if (!row) throw notFound('SESSION_NOT_FOUND', `session ${sessionId} does not exist`);
    return sessionDto(row);
  }

  /** Sessions of a site overlapping [from, to), oldest first; optionally one machine only. */
  async overlapping(
    siteId: string,
    from: Date,
    to: Date,
    machineId?: string,
  ): Promise<SessionRow[]> {
    return this.select(this.db)
      .where(
        and(
          eq(sessions.site_id, siteId),
          machineId ? eq(sessions.machine_id, machineId) : undefined,
          sql`${sessions.opened_at} < ${to} AND (${sessions.closed_at} IS NULL OR ${sessions.closed_at} > ${from})`,
        ),
      )
      .orderBy(asc(sessions.opened_at));
  }

  /** All sessions of one operation, oldest first. */
  async ofOperation(siteId: string, operationId: string): Promise<SessionRow[]> {
    return this.select(this.db)
      .where(and(eq(sessions.site_id, siteId), eq(sessions.operation_id, operationId)))
      .orderBy(asc(sessions.opened_at));
  }

  /** The open session per machine of a site. */
  async openOnSite(siteId: string): Promise<SessionRow[]> {
    return this.select(this.db).where(
      and(eq(sessions.site_id, siteId), isNull(sessions.closed_at)),
    );
  }
}
