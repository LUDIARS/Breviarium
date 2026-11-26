// @implements SPEC-br-web-entrance
import type { WebAccess } from '../config/web-access.ts';
import { requiresCloudflareAccess } from './cloudflare-access-guard.ts';

type Headers = Readonly<Record<string, string | undefined>>;

/** The only path the GLab bypass opens (Cloudflare's Bypass policy is set on this path only). */
export const GLAB_BYPASS_PREFIX = '/glab';

const READ_METHODS: ReadonlySet<string> = new Set(['GET', 'HEAD']);

/** `/glab` itself or below it, on the normalised pathname (`/glab/../api` is `/api` by then). */
export function isGlabBypassPath(path: string): boolean {
  return path === GLAB_BYPASS_PREFIX || path.startsWith(`${GLAB_BYPASS_PREFIX}/`);
}

/**
 * True only for the bypass: enabled, a non-local request (one that would need Access), no
 * `Cf-Access-Jwt-Assertion` header at all, a read method and a path under `/glab`. A request that
 * carries a JWT (even an empty or broken one) is always verified as before and never falls back here.
 */
export function admitsGlabGuest(enabled: boolean, method: string, path: string, headers: Headers, access: WebAccess): boolean {
  return (
    enabled &&
    requiresCloudflareAccess(headers, access) &&
    headers['cf-access-jwt-assertion'] === undefined &&
    READ_METHODS.has(method.toUpperCase()) &&
    isGlabBypassPath(path)
  );
}
