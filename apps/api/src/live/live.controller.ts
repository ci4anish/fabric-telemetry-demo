import { siteId } from '@steelview/shared';
import { ZodPipe } from '../http/zod.pipe';
import { Controller, Param, Sse, type MessageEvent } from '@nestjs/common';
import { map, type Observable } from 'rxjs';
import { SitesService } from '../sites/sites.service';
import { LiveService } from './live.service';

@Controller('v1/sites/:site')
export class LiveController {
  constructor(
    private readonly live: LiveService,
    private readonly sites: SitesService,
  ) {}

  /** SSE: `snapshot`, then `changes` (only changed rows) and `heartbeat` every tick. 404 for an unknown site. */
  @Sse('stream')
  async stream(
    @Param('site', new ZodPipe(siteId)) site: string,
  ): Promise<Observable<MessageEvent>> {
    await this.sites.getSite(site);
    return this.live.stream(site).pipe(map((m) => ({ type: m.type, data: m.data })));
  }
}
