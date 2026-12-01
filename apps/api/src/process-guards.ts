import { Logger } from '@nestjs/common';

/**
 * Node 22 exits on an unhandled promise rejection. One stray rejection (a timer callback, a
 * fire-and-forget promise) must not take the single backend instance down: log it loudly instead.
 * Uncaught synchronous exceptions keep Node's default (exit), since the process state is unknown.
 */
export function installProcessGuards(logger = new Logger('Process')): () => void {
  const onRejection = (reason: unknown) => {
    logger.error(
      `unhandled promise rejection: ${reason instanceof Error ? (reason.stack ?? reason.message) : String(reason)}`,
    );
  };
  process.on('unhandledRejection', onRejection);
  return () => process.off('unhandledRejection', onRejection);
}
