import logger from '@/lib/logger';

// Liveness/readiness endpoint. The ALB target group health check is configured
// against /<app_name>/health by the manifest renderer (ENG-29404); with
// basePath set to /<app_name>, requests land here. Returning 200 unblocks the
// deploy WaitForRollout activity (ENG-29411).
//
// Logged at info so a freshly deployed app emits visible request-path logs
// out of the box — useful as a "yes, my logger is wired up" smoke test.
// The kubelet probes this every few seconds; if the volume gets noisy on a
// real app, drop the call to debug or remove it entirely.
export function GET() {
  logger.info('health check');
  return new Response('ok', {
    status: 200,
    headers: { 'content-type': 'text/plain' },
  });
}
