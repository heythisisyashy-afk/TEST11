import { createPublicKey, verify as verifySignature, type KeyObject } from 'node:crypto';
import { errors } from './errors.js';

/**
 * Google Identity Services ID-token verification.
 *
 * The frontend receives a signed JWT ("credential") from Google when the user picks an account in the
 * "Continue with Google" flow and sends it to POST /api/auth/google. Here we verify the RS256 signature
 * against Google's published JWKS, plus issuer, audience, expiry and verified-email claims, so a forged
 * or foreign token can never sign anyone in.
 */
const GOOGLE_CERTS_URL = 'https://www.googleapis.com/oauth2/v3/certs';
const GOOGLE_ISSUERS = new Set(['accounts.google.com', 'https://accounts.google.com']);
const KEY_CACHE_MS = 60 * 60 * 1000;
const CLOCK_SKEW_SECONDS = 60;

export interface GoogleIdentity {
  sub: string;
  email: string;
  emailVerified: true;
  name?: string;
  picture?: string;
}

interface JwtHeader {
  alg?: string;
  kid?: string;
}

interface GoogleClaims {
  iss?: string;
  aud?: string | string[];
  sub?: string;
  email?: string;
  email_verified?: boolean | string;
  name?: string;
  picture?: string;
  exp?: number;
  iat?: number;
}

export interface GoogleJwk {
  kid?: string;
  kty?: string;
  alg?: string;
  use?: string;
  n?: string;
  e?: string;
  [key: string]: unknown;
}

export type GoogleCertsFetcher = () => Promise<{ keys: GoogleJwk[] }>;

let cached: { keys: Map<string, KeyObject>; expiresAt: number } | null = null;

async function fetchGoogleCerts(): Promise<{ keys: GoogleJwk[] }> {
  const response = await fetch(GOOGLE_CERTS_URL, {
    headers: { accept: 'application/json' },
    signal: AbortSignal.timeout(8_000),
  });
  if (!response.ok) throw new Error(`Google certs endpoint returned ${response.status}`);
  return (await response.json()) as { keys: GoogleJwk[] };
}

function toKeyMap(jwks: GoogleJwk[]): Map<string, KeyObject> {
  const map = new Map<string, KeyObject>();
  for (const jwk of jwks) {
    if (typeof jwk.kid !== 'string' || jwk.kty !== 'RSA') continue;
    try {
      map.set(jwk.kid, createPublicKey({ key: jwk as never, format: 'jwk' }));
    } catch {
      /* skip malformed key */
    }
  }
  return map;
}

async function loadKeys(fetcher: GoogleCertsFetcher, forceRefresh: boolean, useCache: boolean): Promise<Map<string, KeyObject>> {
  if (useCache && !forceRefresh && cached && cached.expiresAt > Date.now()) return cached.keys;
  let payload: { keys: GoogleJwk[] };
  try {
    payload = await fetcher();
  } catch {
    throw errors.unauthorized('Could not verify Google sign-in right now. Please try again.');
  }
  const keys = toKeyMap(Array.isArray(payload?.keys) ? payload.keys : []);
  if (useCache) cached = { keys, expiresAt: Date.now() + (keys.size ? KEY_CACHE_MS : 60_000) };
  return keys;
}

/** Test helper: forget cached Google signing keys. */
export function resetGoogleCertCache(): void {
  cached = null;
}

export async function verifyGoogleIdToken(
  credential: string,
  audience: string,
  options: { fetchCerts?: GoogleCertsFetcher; now?: number } = {},
): Promise<GoogleIdentity> {
  if (!audience) throw errors.unauthorized('Google sign-in is not configured.');
  const parts = credential.split('.');
  if (parts.length !== 3 || parts.some((part) => !part)) throw errors.unauthorized('Invalid Google credential.');
  const [headerPart, payloadPart, signaturePart] = parts as [string, string, string];

  let header: JwtHeader;
  let claims: GoogleClaims;
  try {
    header = JSON.parse(Buffer.from(headerPart, 'base64url').toString('utf8')) as JwtHeader;
    claims = JSON.parse(Buffer.from(payloadPart, 'base64url').toString('utf8')) as GoogleClaims;
  } catch {
    throw errors.unauthorized('Invalid Google credential.');
  }
  if (header.alg !== 'RS256' || !header.kid) throw errors.unauthorized('Unsupported Google credential.');

  const now = Math.floor((options.now ?? Date.now()) / 1000);
  if (typeof claims.exp !== 'number' || claims.exp + CLOCK_SKEW_SECONDS < now) {
    throw errors.unauthorized('Google credential has expired. Please try again.');
  }
  if (typeof claims.iat === 'number' && claims.iat > now + 300) {
    throw errors.unauthorized('Google credential is not valid yet.');
  }
  if (!claims.iss || !GOOGLE_ISSUERS.has(claims.iss)) throw errors.unauthorized('Google credential issuer is invalid.');
  const audiences = Array.isArray(claims.aud) ? claims.aud : claims.aud ? [claims.aud] : [];
  if (!audiences.includes(audience)) throw errors.unauthorized('Google credential was not issued for this app.');
  if (!claims.sub || !claims.email) throw errors.unauthorized('Google account did not share an email address.');
  if (claims.email_verified !== true && claims.email_verified !== 'true') {
    throw errors.unauthorized('Your Google email address is not verified.');
  }

  // Tests (and other callers) can inject their own key set; production uses Google's JWKS with a TTL cache
  // and one forced refresh when Google rotates to a key id we have not seen yet.
  const customFetcher = options.fetchCerts;
  const fetcher = customFetcher ?? fetchGoogleCerts;
  const useCache = !customFetcher;
  let keys = await loadKeys(fetcher, false, useCache);
  let key = keys.get(header.kid);
  if (!key) {
    keys = await loadKeys(fetcher, true, useCache);
    key = keys.get(header.kid);
  }
  if (!key) throw errors.unauthorized('Google signing key is unknown.');

  const signatureValid = verifySignature(
    'RSA-SHA256',
    Buffer.from(`${headerPart}.${payloadPart}`),
    key,
    Buffer.from(signaturePart, 'base64url'),
  );
  if (!signatureValid) throw errors.unauthorized('Google credential signature is invalid.');

  return {
    sub: claims.sub,
    email: claims.email.toLowerCase(),
    emailVerified: true,
    name: typeof claims.name === 'string' && claims.name.trim() ? claims.name.trim() : undefined,
    picture: typeof claims.picture === 'string' ? claims.picture : undefined,
  };
}
