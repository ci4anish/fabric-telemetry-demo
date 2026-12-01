import { Global, Module } from '@nestjs/common';
import { systemClock } from '@steelview/shared';
import { CLOCK } from './clock';

/** Provides the system clock; tests override the CLOCK token with a FakeClock. */
@Global()
@Module({
  providers: [{ provide: CLOCK, useValue: systemClock }],
  exports: [CLOCK],
})
export class ClockModule {}
