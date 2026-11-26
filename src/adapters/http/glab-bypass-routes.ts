// @implements SPEC-br-web-entrance
import { getCrossSprint, loadPublicCrossSprintBoard } from '../../cross-sprints/application/cross-sprint-use-cases.ts';
import { isPublicProject } from '../../cross-sprints/domain/public-cross-sprint-board.ts';
import { loadProjectOverview } from '../../snapshots/application/project-overview.ts';
import type { AppDeps } from './app-deps.ts';
import { GLAB_BYPASS_PREFIX } from './glab-bypass-guard.ts';
import { renderGuestBoardPage } from './html/glab-guest-board.ts';
import { renderGuestNotFoundPage, renderGuestProjectPage } from './html/glab-guest-pages.ts';
import { htmlResponse } from './responses.ts';
import type { Router } from './router.ts';

const notFound = () => htmlResponse(404, renderGuestNotFoundPage());

/**
 * The GLab bypass pages (spec/feature/web-entrance.md「GLab 公開」): the configured cross-project sprint and
 * the `public` projects in its `related`, read from the register on every request. An internal, unregistered or
 * unrelated project is 404. Every access level gets the same guest rendering (no forms, no links outside `/glab`).
 * Not registered at all while the bypass is disabled.
 */
export function registerGlabBypassRoutes(router: Router, deps: AppDeps): Router {
  const bypass = deps.glabBypass;
  if (!bypass) return router;
  return router
    .add('GET', GLAB_BYPASS_PREFIX, async () => {
      const board = await loadPublicCrossSprintBoard(deps.crossSprints, bypass.crossSprint);
      return board.ok ? htmlResponse(200, renderGuestBoardPage(board.value)) : notFound();
    })
    .add('GET', `${GLAB_BYPASS_PREFIX}/projects/:code`, async (_req, params) => {
      const code = (params['code'] ?? '').toLowerCase();
      const sprint = await getCrossSprint(deps.crossSprints, bypass.crossSprint);
      if (!sprint.ok || !sprint.value.related.some((r) => r.toLowerCase() === code)) return notFound();
      const overview = await loadProjectOverview(deps.overview, params['code'] ?? '');
      if (!overview.ok || !isPublicProject(overview.value.project)) return notFound();
      return htmlResponse(200, renderGuestProjectPage(overview.value, sprint.value.actioTeamId));
    });
}
