// @implements SPEC-br-web-entrance
import type { admitsGlabGuest } from '../src/adapters/http/glab-bypass-guard.ts';
import type { ContractOf } from './contract-types.ts';

/**
 * C-50: the GLab bypass admits a guest only when it is enabled, the request is not local (it would need
 * Access), it carries no `Cf-Access-Jwt-Assertion` header at all, the method is GET / HEAD and the path is
 * `/glab` or below it. A request with a JWT, a write, or any other path is never a guest.
 */
export default {
  post: (admitted, enabled, method, path, headers, access) => {
    const forwarded = Object.keys(headers).some((name) => name.startsWith('cf-') || name.startsWith('x-forwarded-') || name === 'forwarded');
    const host = headers['host']?.toLowerCase();
    const local = !forwarded && host !== undefined && access.localAuthorities.has(host);
    const read = method.toUpperCase() === 'GET' || method.toUpperCase() === 'HEAD';
    const underGlab = path === '/glab' || path.startsWith('/glab/');
    const expected = enabled && !local && headers['cf-access-jwt-assertion'] === undefined && read && underGlab;
    if (admitted === expected) return true;
    return admitted ? 'admitted a guest outside the GLab bypass' : 'refused a GLab bypass read';
  },
} satisfies ContractOf<typeof admitsGlabGuest>;
