// @implements SPEC-br-web-entrance
import { percent } from '../../../inspections/domain/inspection-factory.ts';
import type { TeamSprintView } from '../../../inspections/domain/sprint-progress.ts';
import type { ProjectOverview } from '../../../snapshots/application/project-overview.ts';
import { GLAB_BYPASS_PREFIX } from '../glab-bypass-guard.ts';
import { esc } from './escape.ts';
import { shortSha, timeTag } from './format.ts';
import { toolChips } from './inspection-views.ts';
import { page } from './layout.ts';
import { doneBar, planningSprintList, progressBar } from './sprint-views.ts';
import { lifecycleLines } from './workflow-sections.ts';

const BACK = `<p><a href="${GLAB_BYPASS_PREFIX}">← GLab のスプリントへ</a></p>`;

function header(o: ProjectOverview): string {
  const head = o.head
    ? `HEAD <code>${esc(shortSha(o.head.headSha))}</code> (${timeTag(o.head.headCommittedAt)}、tag ${o.head.tagCount})`
    : 'HEAD 未取得';
  return `<section class="card"><div class="project-head"><h1>${esc(o.project.name)}</h1><code>${esc(o.project.code)}</code><span class="badge">${esc(o.project.classification)}</span></div>
${lifecycleLines(o.workflow.lifecycle)}<p class="small">${head}</p>${toolChips(o.tools)}</section>`;
}

/** This project's share in the GLab team only: whole-sprint counts and other teams carry work that is not public. */
function teamShare(team: TeamSprintView | undefined): string {
  const title = '<h2>スプリント (GLab チームでの持ち分)</h2>';
  if (!team) return `<section class="card">${title}<p class="muted">このプロジェクトは GLab チームのスプリントには入っていません (タスクはこのチームの外で管理)。</p></section>`;
  const a = team.active;
  const active = a
    ? `<p><strong>${esc(a.name)}</strong></p>${a.goal ? `<p class="small">ゴール: ${esc(a.goal)}</p>` : ''}<p class="small">開始 ${esc(a.startsOn)} / 終了 ${esc(a.endsOn)}</p>
<div class="bars">${doneBar('このプロジェクト', a.project)}${progressBar(`経過: ${percent(a.elapsed)} (残 ${a.remainingDays} 日)`, Math.round(a.elapsed * 100), 100)}</div>`
    : '<p class="muted">アクティブなスプリントなし</p>';
  return `<section class="card">${title}${active}${planningSprintList(team.planningSprints)}<p class="small">未割付バックログ (このプロジェクト): ${team.backlogUnassigned.project} 件</p></section>`;
}

/**
 * `GET /glab/projects/:code`: what a person without an Access JWT may see of a public related project — the
 * lifecycle, HEAD, the tool classes and its own share of the GLab team's sprints. Left out: the workflow sections
 * (their reasons count the whole sprint, internal work included), the inspection evidence and the source errors
 * (they can carry local paths and URLs), the AI playtests (the game's own content), the summaries, the links out
 * to services behind Access, team-wide counts and every form.
 */
export function renderGuestProjectPage(o: ProjectOverview, teamId: string): string {
  const team = o.sprints?.teams.find((t) => t.teamId === teamId);
  const body = `${BACK}${header(o)}
${teamShare(team)}
<p class="small muted">閲覧のみ (GLab 公開)。検査の証跡・ソースの状態・AI プレイテストは表示しません。</p>`;
  return page(`${o.project.name} (${o.project.code}) — GLab — Breviarium`, body, 'guest');
}

/** The same 404 for an unregistered, an internal and an unrelated project (no hint which). */
export function renderGuestNotFoundPage(): string {
  return page('見つかりません — Breviarium', `<h1>見つかりません</h1><p>このページは GLab 公開の対象ではありません。</p>${BACK}`, 'guest');
}
