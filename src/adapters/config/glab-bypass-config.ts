// @implements SPEC-br-web-entrance
type Env = Readonly<Record<string, string | undefined>>;

/**
 * The GLab bypass entrance (spec/feature/web-entrance.md「GLab 公開」): which cross-project sprint
 * `/glab` shows to a request without a Cloudflare Access JWT. The related projects are read from the
 * cross-sprint register at request time, never fixed here. Absent = the entrance does not exist.
 */
export interface GlabBypassConfig {
  /** Code of the cross-project sprint (`data/cross-sprints.json`), e.g. `GLab`. */
  readonly crossSprint: string;
}

export class GlabBypassConfigError extends Error {}

/** Same form as a cross-sprint code (spec/feature/cross-project-sprints.md). */
const CODE = /^[A-Za-z][A-Za-z0-9]{0,15}$/;

/** `EXCUBITOR_SERVICE_CONFIG_JSON` = `{ glabBypass: { crossSprint } }`; other keys are ignored. */
function fromServiceConfig(serialized: string | undefined): string | undefined {
  if (serialized === undefined || !serialized.trim()) return undefined;
  let config: unknown;
  try {
    config = JSON.parse(serialized);
  } catch {
    throw new GlabBypassConfigError('EXCUBITOR_SERVICE_CONFIG_JSON is not valid JSON');
  }
  if (typeof config !== 'object' || config === null || Array.isArray(config) || !('glabBypass' in config)) return undefined;
  const bypass = config.glabBypass;
  if (bypass === null || bypass === false) return undefined;
  const code: unknown = typeof bypass === 'object' && !Array.isArray(bypass) && 'crossSprint' in bypass ? bypass.crossSprint : undefined;
  if (typeof code !== 'string') throw new GlabBypassConfigError('EXCUBITOR_SERVICE_CONFIG_JSON glabBypass must be { "crossSprint": "<code>" }');
  return code.trim() || undefined;
}

/**
 * `BREVIARIUM_GLAB_BYPASS_SPRINT` wins when set; otherwise Excubitor's service config is read.
 * Neither → undefined (disabled, the default). A malformed code fails at startup.
 */
export function readGlabBypassConfig(env: Env): GlabBypassConfig | undefined {
  const explicit = env['BREVIARIUM_GLAB_BYPASS_SPRINT']?.trim();
  const code = explicit || fromServiceConfig(env['EXCUBITOR_SERVICE_CONFIG_JSON']);
  if (!code) return undefined;
  if (!CODE.test(code)) throw new GlabBypassConfigError('BREVIARIUM_GLAB_BYPASS_SPRINT must be a cross-sprint code (a letter then up to 15 letters or digits)');
  return { crossSprint: code };
}
