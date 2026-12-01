import { ApiClient } from '@steelview/simulator';

/** Same origin: the api serves this page (Vite proxies /v1 in development). */
export const api = new ApiClient((url, init) => window.fetch(url, init), '');

export class HttpError extends Error {
  constructor(
    readonly status: number,
    readonly body: unknown,
  ) {
    super(
      typeof body === 'object' && body && 'message' in body
        ? String((body as { message: unknown }).message)
        : `HTTP ${status}`,
    );
  }
}

export async function getJson<T>(path: string): Promise<T> {
  const res = await api.request<T>('GET', path);
  if (res.status !== 200) throw new HttpError(res.status, res.body);
  return res.body;
}

export async function postJson<T>(path: string, body: unknown): Promise<T> {
  const res = await api.request<T>('POST', path, body);
  if (res.status !== 200 && res.status !== 201) throw new HttpError(res.status, res.body);
  return res.body;
}
