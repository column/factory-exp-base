import 'server-only';

// Helpers for calling Column-managed resources (internalapi, S3 buckets, ...)
// through internalappsproxy. The proxy owns SigV4 signing and authorization,
// so app code issues plain HTTP requests and never touches an AWS SDK.
//
// The platform injects INTERNALAPPSPROXY_URL on every deployed pod, pointing
// at the in-cluster proxy listener. For laptop dev set it in `.env.local` to
// the tailnet proxy URL, e.g.
//   INTERNALAPPSPROXY_URL=https://internalappsproxy-service-live.tail3d4e4.ts.net
const APP_NAME = 'factory-exp';

// resourceProxyUrl joins INTERNALAPPSPROXY_URL with a resource's canonical
// proxy path (e.g. `/resources/s3/<bucket>/<key>`). Throws when the env var is
// unset so a missing local-dev config fails with a clear message rather than
// hitting a bogus URL.
export function resourceProxyUrl(proxyPath: string): string {
  const base = process.env.INTERNALAPPSPROXY_URL;
  if (!base) {
    throw new Error(
      'INTERNALAPPSPROXY_URL is not set — set it in .env.local for dev, or rebuild the deploy template',
    );
  }
  return base.replace(/\/$/, '') + proxyPath;
}

// resourceProxyHeaders returns the headers every resource-proxy request needs.
// `X-Column-Internal-App-Name` declares which app the caller is acting as; the
// proxy only honors it on the local-dev (tailnet) path and ignores it
// in-cluster, where the caller app is derived from the pod identity. Sending
// it unconditionally keeps local dev working without leaking trust in prod.
export function resourceProxyHeaders(): Record<string, string> {
  return { 'X-Column-Internal-App-Name': APP_NAME };
}
