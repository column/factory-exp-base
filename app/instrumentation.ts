// Next.js calls register() once when the server boots. We use it to emit a
// startup log line so every deploy produces a visible "app starting" event
// in Datadog — useful when a container fails to start and you need to
// confirm whether it reached the Node runtime at all.
//
// https://nextjs.org/docs/app/building-your-application/optimizing/instrumentation
export async function register() {
  if (process.env.NEXT_RUNTIME === 'nodejs') {
    const { default: logger } = await import('./lib/logger');
    logger.info(
      {
        node_env: process.env.NODE_ENV,
        log_level: process.env.LOG_LEVEL || 'info',
        base_path: process.env.BASE_PATH || '',
      },
      'app starting',
    );
  }
}
