import { Controller, Get } from '@nestjs/common';
import { SIGNALS } from '@steelview/shared';

@Controller()
export class HealthController {
  @Get('healthz')
  health(): { status: 'ok'; signals: readonly string[] } {
    return { status: 'ok', signals: SIGNALS };
  }
}
