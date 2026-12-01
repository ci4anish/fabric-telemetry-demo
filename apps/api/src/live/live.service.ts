import { Inject, Injectable } from '@nestjs/common';
import { Interval } from '@nestjs/schedule';
import { Observable, Subject } from 'rxjs';
import { CLOCK, type Clock } from '../clock';

export interface LiveMessage {
  type: string;
  data: object;
}

/** In-process fan-out to SSE clients, one subject per site (PRD 11.0a: exactly one instance). */
@Injectable()
export class LiveService {
  private readonly sites = new Map<string, { subject: Subject<LiveMessage>; clients: number }>();

  constructor(@Inject(CLOCK) private readonly clock: Clock) {}

  stream(siteId: string): Observable<LiveMessage> {
    return new Observable<LiveMessage>((subscriber) => {
      let site = this.sites.get(siteId);
      if (!site) {
        site = { subject: new Subject<LiveMessage>(), clients: 0 };
        this.sites.set(siteId, site);
      }
      site.clients += 1;
      const sub = site.subject.subscribe(subscriber);
      return () => {
        sub.unsubscribe();
        site.clients -= 1;
        if (site.clients === 0) this.sites.delete(siteId);
      };
    });
  }

  @Interval('live-ticker', 2000)
  tick(): void {
    const at = this.clock.now().toISOString();
    for (const site of this.sites.values()) {
      site.subject.next({ type: 'heartbeat', data: { at } });
    }
  }
}
