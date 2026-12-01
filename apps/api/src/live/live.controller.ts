import { Controller, Param, Sse, type MessageEvent } from '@nestjs/common';
import { map, type Observable } from 'rxjs';
import { LiveService } from './live.service';

@Controller('v1/sites/:site')
export class LiveController {
  constructor(private readonly live: LiveService) {}

  @Sse('stream')
  stream(@Param('site') site: string): Observable<MessageEvent> {
    return this.live.stream(site).pipe(map((m) => ({ type: m.type, data: m.data })));
  }
}
