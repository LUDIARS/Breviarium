// @implements SPEC-br-web-entrance
import type { RelatedProjectView } from '../../../cross-sprints/domain/cross-sprint-board.ts';
import type { PublicActiveSprint, PublicCrossSprintBoard } from '../../../cross-sprints/domain/public-cross-sprint-board.ts';
import { percent } from '../../../inspections/domain/inspection-factory.ts';
import { GLAB_BYPASS_PREFIX } from '../glab-bypass-guard.ts';
import { esc } from './escape.ts';
import { timeTag } from './format.ts';
import { page } from './layout.ts';
import { doneBar, planningSprintList, progressBar } from './sprint-views.ts';

/** A related project's page inside the GLab bypass. */
export function glabProjectPath(code: string): string {
  return `${GLAB_BYPASS_PREFIX}/projects/${encodeURIComponent(code)}`;
}

/**
 * What each state means to a visitor. A project whose tasks live outside the team (its own Cc team, another
 * board) is `not-in-team`: say so plainly instead of showing a 0/0 share. `unregistered` never reaches the
 * public board (only registered public projects do); it is kept for a total map.
 */
function statusText(status: RelatedProjectView['status'], team: string): string {
  if (status === 'not-in-team') return `${team} のスプリントには入っていません (タスクはこのチームの外で管理)`;
  if (status === 'no-snapshot') return 'Actio の集計がありません';
  if (status === 'unregistered') return 'Breviarium に未登録';
  return 'チームに割当済み';
}

function relatedItem(r: RelatedProjectView, team: string): string {
  const link = `<a href="${esc(glabProjectPath(r.code))}">${esc(r.name)}</a> <code>${esc(r.code)}</code>`;
  if (r.status !== 'in-team') return `<li>${link} <span class="small muted">${esc(statusText(r.status, team))}</span></li>`;
  const tasks = r.activeSprintTasks ? `スプリント内 完了 ${r.activeSprintTasks.done}/${r.activeSprintTasks.total}` : 'アクティブなスプリントなし';
  return `<li>${link} <span class="small">${esc(tasks)}・未割付バックログ ${r.backlogUnassigned ?? 0} 件</span></li>`;
}

function activeBlock(a: PublicActiveSprint): string {
  const share = a.tasks.total > 0
    ? doneBar('公開プロジェクトの持ち分 (合計)', a.tasks)
    : `<p class="small muted">公開プロジェクトのタスクは、このスプリントに入っていません。</p>`;
  return `<p><strong>${esc(a.name)}</strong></p>${a.goal ? `<p class="small">ゴール: ${esc(a.goal)}</p>` : ''}<p class="small">開始 ${esc(a.startsOn)} / 終了 ${esc(a.endsOn)}</p>
<div class="bars">${share}${progressBar(`経過: ${percent(a.elapsed)} (残 ${a.remainingDays} 日)`, Math.round(a.elapsed * 100), 100)}</div>`;
}

function sprints(b: PublicCrossSprintBoard): string {
  if (!b.generatedAt) return '<section class="card"><h2>スプリント</h2><p class="muted">スプリントの集計はまだありません。</p></section>';
  const meta = `<p class="small muted">Actio 集計: ${timeTag(b.generatedAt)} (チーム ${esc(b.teamName ?? '—')})。件数は下の公開プロジェクトのうち、このチームのスプリントに入っているものの持ち分だけを数える。</p>`;
  const active = b.active ? activeBlock(b.active) : '<p class="muted">アクティブなスプリントなし</p>';
  return `<section class="card"><h2>スプリント</h2>${meta}${active}${planningSprintList(b.planningSprints)}<p class="small">未割付バックログ: ${b.backlogUnassigned ?? 0} 件 (公開プロジェクトの合計)</p></section>`;
}

/**
 * `GET /glab`: the GLab cross-project sprint for a person without an Access JWT. Only the `public` related
 * projects appear, and every count is their own share (no team-wide figure that carries internal work).
 */
export function renderGuestBoardPage(b: PublicCrossSprintBoard): string {
  const team = b.teamName ?? 'このチーム';
  const items = b.related.length === 0 ? '<p class="muted">公開しているプロジェクトはありません。</p>' : `<ul class="plain">${b.related.map((r) => relatedItem(r, team)).join('')}</ul>`;
  const head = `<section class="card"><div class="project-head"><h1>${esc(b.name)}</h1><code>${esc(b.code)}</code><span class="badge">横断スプリント</span></div><p class="small">公開プロジェクト ${b.related.length} 件</p></section>`;
  const related = `<section class="card" aria-labelledby="related-title"><h2 id="related-title">関連</h2><p class="small muted">このスプリントに関わる公開プロジェクト。</p>${items}</section>`;
  return page(`${b.name} (${b.code}) — GLab — Breviarium`, `${head}${sprints(b)}${related}`, 'guest');
}
