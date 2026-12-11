import 'server-only';

import { resourceProxyHeaders, resourceProxyUrl } from '@/lib/resource-proxy';

// The token broker mints a short-lived Google access token for the acting user,
// scoped to whatever that user connected and authorized this app for. The app
// authenticates as itself (pod identity in prod; the X-Column-Internal-App-Name
// header on the local-dev tailnet path) and names the acting user via
// X-Column-User. The broker verifies the user authorized this app before
// minting, so an app can only ever act as a user who consented to it — never an
// arbitrary user. See internalappsproxy /broker/google/token.
const BROKER_GOOGLE_TOKEN_PATH = '/broker/google/token';

// The broker's "no usable token" states (returned as HTTP 409 with a structured
// body), plus the transient/opaque cases we synthesize from the status.
export type GoogleTokenErrorCode =
  | 'google_not_connected'
  | 'google_app_not_authorized'
  | 'google_app_consent_required'
  | 'rate_limited'
  | 'unavailable';

// The broker's structured auth-error body (internalappsproxy broker.go): a
// machine-readable code, a ready-to-use grant_url into the trusted home app's
// consent route, and the app's declared scopes the user still needs to grant.
type BrokerAuthError = {
  error?: string;
  grant_url?: string;
  missing_scopes?: string[];
};

export class GoogleTokenError extends Error {
  readonly code: GoogleTokenErrorCode;
  // The consent URL the broker returned (into the home app's /authorize page).
  // Present for the google_* auth states; undefined for rate_limited/unavailable.
  // Surface it to the user so they can (re-)authorize this app and return —
  // e.g. via <GoogleErrorModal>.
  readonly grantURL?: string;
  // Declared scopes the user still needs to grant, when the broker reported them.
  readonly missingScopes: string[];

  constructor(
    message: string,
    code: GoogleTokenErrorCode,
    grantURL?: string,
    missingScopes: string[] = [],
  ) {
    super(message);
    this.name = 'GoogleTokenError';
    this.code = code;
    this.grantURL = grantURL;
    this.missingScopes = missingScopes;
  }
}

// getGoogleAccessToken mints a Google access token for `user` on behalf of this
// app. `user` must be the current session user (the app may only act as the
// signed-in user); pass getCurrentSession().user, never a hardcoded address.
export async function getGoogleAccessToken(user: string): Promise<string> {
  const resp = await fetch(resourceProxyUrl(BROKER_GOOGLE_TOKEN_PATH), {
    method: 'POST',
    headers: {
      ...resourceProxyHeaders(),
      'X-Column-User': user,
    },
    cache: 'no-store',
  });

  if (!resp.ok) {
    const detail = await resp.text().catch(() => '');
    throw tokenErrorFromResponse(resp.status, detail);
  }

  const body = (await resp.json()) as { access_token?: string };
  if (!body.access_token) {
    throw new GoogleTokenError('The token broker returned no access token.', 'unavailable');
  }
  return body.access_token;
}

const AUTH_CODES = [
  'google_not_connected',
  'google_app_not_authorized',
  'google_app_consent_required',
] as const;

type GoogleAuthCode = (typeof AUTH_CODES)[number];

function isAuthCode(code: string | undefined): code is GoogleAuthCode {
  return code !== undefined && (AUTH_CODES as readonly string[]).includes(code);
}

// Maps a failed broker mint to a typed error. The broker returns its
// no-usable-token states as HTTP 409 with { error, grant_url, missing_scopes },
// so we parse that and carry grant_url through for the UI to link the user to
// (re-)authorize. Other statuses (rate limit, opaque failures) have no body to
// act on and fall back to a plain message.
function tokenErrorFromResponse(status: number, body: string): GoogleTokenError {
  const parsed = parseBrokerAuthError(body);
  if (parsed && isAuthCode(parsed.error) && parsed.grant_url) {
    return new GoogleTokenError(
      messageForAuthCode(parsed.error),
      parsed.error,
      parsed.grant_url,
      parsed.missing_scopes ?? [],
    );
  }
  if (status === 429) {
    return new GoogleTokenError(
      'Google rate-limited the token request. Try again in a moment.',
      'rate_limited',
    );
  }
  return new GoogleTokenError(
    `Could not get a Google token (proxy returned ${status}).`,
    'unavailable',
  );
}

function parseBrokerAuthError(body: string): BrokerAuthError | null {
  if (!body) return null;
  try {
    return JSON.parse(body) as BrokerAuthError;
  } catch {
    return null;
  }
}

function messageForAuthCode(code: GoogleAuthCode): string {
  switch (code) {
    case 'google_not_connected':
      return "You haven't connected your Google account yet. Connect it to use this page.";
    case 'google_app_not_authorized':
      return "This app isn't authorized to use your Google account yet.";
    case 'google_app_consent_required':
      return "This app needs Google access it doesn't have yet — authorize it to continue.";
  }
}
