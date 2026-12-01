/** A minimal SSE client over fetch, for integration tests against a listening app. */
export interface SseEvent {
  type: string;
  data: any; // eslint-disable-line @typescript-eslint/no-explicit-any -- asserted field by field
  receivedAt: number;
}

export async function sseClient(url: string) {
  const abort = new AbortController();
  const res = await fetch(url, { signal: abort.signal, headers: { accept: 'text/event-stream' } });
  const events: SseEvent[] = [];
  const waiters: { pred: (e: SseEvent) => boolean; resolve: (e: SseEvent) => void }[] = [];

  const push = (e: SseEvent) => {
    events.push(e);
    for (const w of [...waiters]) {
      if (w.pred(e)) {
        waiters.splice(waiters.indexOf(w), 1);
        w.resolve(e);
      }
    }
  };

  const done = (async () => {
    if (!res.body || res.status !== 200) return;
    const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
    let buffer = '';
    try {
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        buffer += value;
        let idx: number;
        while ((idx = buffer.indexOf('\n\n')) >= 0) {
          const block = buffer.slice(0, idx);
          buffer = buffer.slice(idx + 2);
          let type = 'message';
          const data: string[] = [];
          for (const line of block.split('\n')) {
            if (line.startsWith('event:')) type = line.slice(6).trim();
            else if (line.startsWith('data:')) data.push(line.slice(5).trimStart());
          }
          if (data.length > 0)
            push({ type, data: JSON.parse(data.join('\n')), receivedAt: Date.now() });
        }
      }
    } catch {
      // aborted
    }
  })();

  return {
    status: res.status,
    events,
    /** The next event (from now on, or already received after `since`) matching the predicate. */
    next(
      type: string,
      timeoutMs = 5000,
      pred: (e: SseEvent) => boolean = () => true,
      since = events.length,
    ): Promise<SseEvent> {
      const found = events.slice(since).find((e) => e.type === type && pred(e));
      if (found) return Promise.resolve(found);
      return new Promise((resolve, reject) => {
        const timer = setTimeout(
          () => reject(new Error(`no ${type} event within ${timeoutMs} ms`)),
          timeoutMs,
        );
        waiters.push({
          pred: (e) => e.type === type && pred(e),
          resolve: (e) => {
            clearTimeout(timer);
            resolve(e);
          },
        });
      });
    },
    count: (type: string) => events.filter((e) => e.type === type).length,
    async close() {
      abort.abort();
      await done;
    },
  };
}
