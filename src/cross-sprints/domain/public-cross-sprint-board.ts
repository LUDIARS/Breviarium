// @implements SPEC-br-cross-sprints
// @implements SPEC-br-web-entrance
import type { PlanningSprintFact } from '../../inspections/domain/evidence.ts';
import type { DoneOfTotal } from '../../inspections/domain/sprint-progress.ts';
import type { Project } from '../../registry/domain/model.ts';
import { buildCrossSprintBoard, type RelatedInput, type RelatedProjectView } from './cross-sprint-board.ts';
import type { CrossSprint } from './model.ts';

/** The active sprint as the public view may show it: dates, elapsed time and the public projects' tasks only. */
export interface PublicActiveSprint {
  readonly name: string;
  readonly goal: string | null;
  readonly startsOn: string;
  readonly endsOn: string;
  readonly elapsed: number;
  readonly remainingDays: number;
  /** Sum of the public related projects' shares; the team-wide counts are left out (they include internal work). */
  readonly tasks: DoneOfTotal;
}

/**
 * The read model of the GLab bypass (`/glab`): only the `public` projects of `related`. The team-wide figures
 * (whole-sprint counts, critical path, executors, overdue, class, team backlog) carry internal projects' work,
 * so they are replaced by the public projects' own shares or left out. Sprint name, goal and dates are the team's.
 */
export interface PublicCrossSprintBoard {
  readonly code: string;
  readonly name: string;
  readonly teamName: string | null;
  readonly generatedAt: string | null;
  readonly today: string | null;
  readonly active: PublicActiveSprint | null;
  readonly planningSprints: readonly PlanningSprintFact[];
  /** Sum of the public projects' unassigned backlog; null when no public project carries the team. */
  readonly backlogUnassigned: number | null;
  readonly related: readonly RelatedProjectView[];
}

/** A registered project the bypass may show. Unregistered and `internal` projects never are. */
export function isPublicProject(project: Project | undefined): project is Project {
  return project?.classification === 'public';
}

function sum(views: readonly RelatedProjectView[]): DoneOfTotal {
  return views.reduce<DoneOfTotal>(
    (acc, v) => (v.activeSprintTasks ? { done: acc.done + v.activeSprintTasks.done, total: acc.total + v.activeSprintTasks.total, cancelled: acc.cancelled + v.activeSprintTasks.cancelled } : acc),
    { done: 0, total: 0, cancelled: 0 },
  );
}

/**
 * Builds the public view. The team's own facts (sprint name, goal, dates, elapsed, planning sprints) are the same
 * in every related snapshot that carries the team, so they come from the freshest one even when only an internal
 * project carries it. Everything per project — the 関連 list and every count — comes from the public projects only.
 */
export function buildPublicCrossSprintBoard(crossSprint: CrossSprint, related: readonly RelatedInput[]): PublicCrossSprintBoard {
  const team = buildCrossSprintBoard(crossSprint, related);
  const shown = related.filter((r) => isPublicProject(r.project));
  const views = buildCrossSprintBoard({ ...crossSprint, related: shown.map((r) => r.code) }, shown).related;
  const inTeam = views.filter((r) => r.status === 'in-team');
  const a = team.active;
  return {
    code: crossSprint.code,
    name: crossSprint.name,
    teamName: team.teamName,
    generatedAt: team.generatedAt,
    today: team.today,
    active: a ? { name: a.name, goal: a.goal, startsOn: a.startsOn, endsOn: a.endsOn, elapsed: a.elapsed, remainingDays: a.remainingDays, tasks: sum(inTeam) } : null,
    planningSprints: team.planningSprints,
    backlogUnassigned: team.generatedAt ? inTeam.reduce((n, r) => n + (r.backlogUnassigned ?? 0), 0) : null,
    related: views,
  };
}
