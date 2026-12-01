import type {
  CreateJobRequest,
  CreateSiteRequest,
  IngestResponse,
  JobDto,
  MachineRegistration,
  OpenSessionResponse,
  SiteDto,
} from '@steelview/shared';

/** What the simulator needs from `fetch`; the browser's and Node's fetch both fit. */
export type FetchLike = (
  url: string,
  init: { method: string; headers: Record<string, string>; body?: string },
) => Promise<{ status: number; text(): Promise<string> }>;

export interface ApiResult<T> {
  status: number;
  body: T;
}

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly body: unknown,
    readonly path: string,
  ) {
    super(`${path} → ${status}: ${JSON.stringify(body)}`);
  }
}

/** What the simulated shop calls: the real ApiClient, or an in-browser fake in the dev storyboard. */
export type ShopApi = Pick<
  ApiClient,
  'createJob' | 'openSession' | 'closeSession' | 'confirm' | 'ingest'
>;

/**
 * The public API, and only the public API (PRD 10.1): the backend has no simulation mode, and real
 * gateways would call exactly these endpoints.
 */
export class ApiClient {
  constructor(
    private readonly fetchFn: FetchLike,
    private readonly baseUrl = '',
  ) {}

  async request<T>(
    method: string,
    path: string,
    body?: unknown,
    headers: Record<string, string> = {},
  ): Promise<ApiResult<T>> {
    const res = await this.fetchFn(`${this.baseUrl}${path}`, {
      method,
      headers: { 'content-type': 'application/json', ...headers },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await res.text();
    return { status: res.status, body: (text ? JSON.parse(text) : undefined) as T };
  }

  private async ok<T>(
    method: string,
    path: string,
    body?: unknown,
    expect: number[] = [200, 201],
  ): Promise<T> {
    const res = await this.request<T>(method, path, body);
    if (!expect.includes(res.status)) throw new ApiError(res.status, res.body, path);
    return res.body;
  }

  createSite(req: CreateSiteRequest): Promise<SiteDto> {
    return this.ok('POST', '/v1/sites', req);
  }
  registerMachines(siteId: string, machines: MachineRegistration[]): Promise<unknown> {
    return this.ok('POST', `/v1/sites/${siteId}/machines`, { machines });
  }
  registerOperators(
    siteId: string,
    operators: { operator_id: string; name: string; badge_code: string }[],
  ): Promise<unknown> {
    return this.ok('POST', `/v1/sites/${siteId}/operators`, { operators });
  }
  createJob(req: CreateJobRequest): Promise<JobDto> {
    return this.ok('POST', '/v1/jobs', req);
  }
  openSession(req: {
    site_id: string;
    machine_id: string;
    job_id: string;
    op_no: number;
    operator_id: string;
  }): Promise<OpenSessionResponse> {
    return this.ok('POST', '/v1/sessions', req);
  }
  closeSession(sessionId: string, closedBy: string): Promise<unknown> {
    return this.ok('POST', `/v1/sessions/${sessionId}/close`, { closed_by: closedBy });
  }
  confirm(req: {
    site_id: string;
    operation_id: string;
    good_pcs: number;
    rejected_pcs?: number;
    session_id?: string | null;
    reason?: string | null;
    confirmed_by: string;
  }): Promise<unknown> {
    return this.ok('POST', '/v1/operation-confirmations', req);
  }
  /** Raw: the gateway decides what a non-200 means (resend). */
  ingest(events: unknown[]): Promise<ApiResult<IngestResponse>> {
    return this.request<IngestResponse>('POST', '/v1/ingest', { events });
  }
}
