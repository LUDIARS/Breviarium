import assert from 'node:assert/strict';
import { request } from 'node:http';
import type { AddressInfo } from 'node:net';
import { describe, it } from 'node:test';
import { readGlabBypassConfig } from '../../src/adapters/config/glab-bypass-config.ts';
import { ConfigError, loadConfig } from '../../src/adapters/config/load-config.ts';
import { buildWebAccess, type WebAccess } from '../../src/adapters/config/web-access.ts';
import type { AccessTokenVerifier, AccessVerdict } from '../../src/adapters/http/cloudflare-access-verifier.ts';
import { createApp } from '../../src/adapters/http/create-app.ts';
import { admitsGlabGuest, isGlabBypassPath } from '../../src/adapters/http/glab-bypass-guard.ts';
import { describeHealth } from '../../src/adapters/http/health.ts';
import { GUEST_LABEL, VIEWER_LABEL } from '../../src/adapters/http/html/layout.ts';
import type { AccessLevel, HttpRequest } from '../../src/adapters/http/http-types.ts';
import { createNodeServer } from '../../src/adapters/http/node-server.ts';
import { admitRequest, type EntranceDeps } from '../../src/adapters/http/request-admission.ts';
import { SOURCE_VERSIONS } from '../../src/snapshots/domain/model.ts';
import { actio, actioTeam, activeSprint, NOW, project, sprintTasks, testDeps } from '../support/fixtures.ts';

const access = buildWebAccess(4370, '.example.test', undefined, 'https://br.example.test');
const PUBLIC = { host: 'br.example.test', 'cf-connecting-ip': '192.0.2.1', 'cf-ray': 'x' };

function verifierOf(verdict: AccessVerdict): AccessTokenVerifier & { seen: string[] } {
  const seen: string[] = [];
  return { seen, verify: async (t) => (seen.push(t), verdict) };
}

/** `verifier: null` = Cloudflare Access not configured (an `undefined` argument would take the default). */
function entrance(glabBypass: boolean, verifier: AccessTokenVerifier | null = verifierOf('valid'), webAccess: WebAccess = access): EntranceDeps {
  return { access: webAccess, verifier: verifier ?? undefined, onError: () => undefined, glabBypass };
}

async function outcome(method: string, path: string, headers: Record<string, string>, deps: EntranceDeps): Promise<string> {
  const admission = await admitRequest(method, headers, deps, path);
  if ('level' in admission) return admission.level;
  return `${admission.refusal.status} ${(JSON.parse(admission.refusal.body) as { error: string }).error}`;
}

describe('GLab bypass config', () => {
  const base = { BREVIARIUM_DATA_DIR: 'data', BREVIARIUM_HOST: '127.0.0.1', BREVIARIUM_PORT: '4370' };

  it('is disabled by default and in health', () => {
    const config = loadConfig(base);
    assert.equal(config.glabBypass, undefined);
    assert.equal(describeHealth(config, NOW).access.glabBypass, 'disabled');
  });

  it('reads the cross-sprint code from env first, then from Excubitor service config', () => {
    assert.deepEqual(readGlabBypassConfig({ BREVIARIUM_GLAB_BYPASS_SPRINT: ' GLab ' }), { crossSprint: 'GLab' });
    const json = JSON.stringify({ glabBypass: { crossSprint: 'GLab' } });
    assert.deepEqual(readGlabBypassConfig({ EXCUBITOR_SERVICE_CONFIG_JSON: json }), { crossSprint: 'GLab' });
    assert.deepEqual(readGlabBypassConfig({ EXCUBITOR_SERVICE_CONFIG_JSON: json, BREVIARIUM_GLAB_BYPASS_SPRINT: 'Other' }), { crossSprint: 'Other' });
    for (const off of [{}, { BREVIARIUM_GLAB_BYPASS_SPRINT: ' ' }, { EXCUBITOR_SERVICE_CONFIG_JSON: '{}' }, { EXCUBITOR_SERVICE_CONFIG_JSON: '{"glabBypass":null}' }]) {
      assert.equal(readGlabBypassConfig(off), undefined, JSON.stringify(off));
    }
    const config = loadConfig({ ...base, BREVIARIUM_GLAB_BYPASS_SPRINT: 'GLab' });
    const health = JSON.stringify(describeHealth(config, NOW));
    assert.equal(describeHealth(config, NOW).access.glabBypass, 'enabled');
    assert.doesNotMatch(health, /GLab/);
  });

  it('refuses a malformed code at startup', () => {
    for (const bad of ['../x', 'glab/x', '1GLab', 'a'.repeat(17)]) assert.throws(() => loadConfig({ ...base, BREVIARIUM_GLAB_BYPASS_SPRINT: bad }), ConfigError, bad);
    assert.throws(() => loadConfig({ ...base, EXCUBITOR_SERVICE_CONFIG_JSON: '{"glabBypass":"GLab"}' }), ConfigError);
  });
});

describe('GLab bypass admission', () => {
  it('admits a public read under /glab without a JWT as guest, even with Access unconfigured', async () => {
    for (const deps of [entrance(true), entrance(true, null)]) {
      for (const path of ['/glab', '/glab/', '/glab/projects/Cr']) {
        assert.equal(await outcome('GET', path, PUBLIC, deps), 'guest', path);
        assert.equal(await outcome('HEAD', path, PUBLIC, deps), 'guest', path);
      }
    }
  });

  it('is exactly the previous entrance when disabled', async () => {
    for (const path of ['/glab', '/glab/projects/Cr', '/']) {
      assert.equal(await outcome('GET', path, PUBLIC, entrance(false)), '403 cloudflare_access_required', path);
      assert.equal(await outcome('GET', path, PUBLIC, entrance(false, null)), '503 cloudflare_access_not_configured', path);
      assert.equal(await outcome('GET', path, PUBLIC, { access, verifier: verifierOf('valid'), onError: () => undefined }), '403 cloudflare_access_required', path);
    }
  });

  it('keeps every other path, writes, the API and the summaries behind Access', async () => {
    const deps = entrance(true);
    for (const path of ['/', '/glabx', '/glab.json', '/GLAB', '/projects/Cr', '/cross-sprints/GLab', '/api/cross-sprints', '/api/projects', '/projects/Cr/summary.md', '/projects/Cr/summary.json', '/health']) {
      assert.equal(await outcome('GET', path, PUBLIC, deps), '403 cloudflare_access_required', path);
    }
    for (const method of ['POST', 'PUT', 'DELETE', 'PATCH', 'OPTIONS']) {
      assert.equal(await outcome(method, '/glab', PUBLIC, deps), '403 cloudflare_access_required', method);
    }
  });

  it('verifies a JWT as before and never falls back to guest when it is invalid', async () => {
    const invalid = verifierOf('invalid');
    assert.equal(await outcome('GET', '/glab', { ...PUBLIC, 'cf-access-jwt-assertion': 'broken' }, entrance(true, invalid)), '403 cloudflare_access_invalid');
    assert.deepEqual(invalid.seen, ['broken']);
    assert.equal(await outcome('GET', '/glab', { ...PUBLIC, 'cf-access-jwt-assertion': '' }, entrance(true, invalid)), '403 cloudflare_access_required');
    assert.equal(await outcome('GET', '/glab', { ...PUBLIC, 'cf-access-jwt-assertion': 'ok' }, entrance(true)), 'viewer');
    assert.equal(await outcome('POST', '/glab', { ...PUBLIC, 'cf-access-jwt-assertion': 'ok' }, entrance(true)), '403 read_only_viewer');
  });

  it('does not let forged cf-* headers open anything else', async () => {
    const deps = entrance(true);
    const forged = { ...PUBLIC, 'cf-access-authenticated-user-email': 'a@example.test', 'cf-access-client-id': 'x', 'x-forwarded-for': '127.0.0.1' };
    assert.equal(await outcome('GET', '/projects/Cr', forged, deps), '403 cloudflare_access_required');
    assert.equal(await outcome('GET', '/', { host: '127.0.0.1:4370', 'cf-connecting-ip': '192.0.2.1' }, deps), '403 cloudflare_access_required');
    assert.equal(await outcome('GET', '/glab', { host: 'evil.test' }, deps), '403 host_not_allowed');
    assert.equal(await outcome('GET', '/glab', { ...PUBLIC, origin: 'https://evil.test' }, deps), '403 origin_not_allowed');
    assert.equal(await outcome('GET', '/', { host: '127.0.0.1:4370' }, deps), 'local');
    assert.equal(await outcome('POST', '/glab', { host: '127.0.0.1:4370' }, deps), 'local');
  });

  it('matches the prefix on whole segments only', () => {
    for (const path of ['/glab', '/glab/', '/glab/projects/x']) assert.equal(isGlabBypassPath(path), true, path);
    for (const path of ['/', '/glabx', '/glab.html', '/Glab', '/x/glab']) assert.equal(isGlabBypassPath(path), false, path);
    assert.equal(admitsGlabGuest(true, 'get', '/glab', PUBLIC, access), true);
  });
});

/** Actio's answer for one project: its share of the GLab team's Sprint 12 (whole sprint 18 tasks, 6 done). */
function glabActio(code: string, share: { total: number; done: number }, backlog: number) {
  const tasks = sprintTasks({ project: { total: share.total, byStatus: { todo: share.total - share.done, done: share.done } } });
  return actio({ project: code, teams: [actioTeam({ teamId: 'team_g', teamName: 'GLab', activeSprint: activeSprint({ tasks }), backlogUnassigned: { total: 25, project: backlog } })] });
}

async function glabApp(enabled = true) {
  const { deps, projects, snapshots, crossSprints } = testDeps();
  await projects.put(project({ code: 'glab', name: 'GLAB', classification: 'public', repoPath: 'E:/Secret/GLAB' }));
  await projects.put(project({ code: 'Vo', name: 'Voluptas', classification: 'public', repoPath: 'E:/Secret/Voluptas' }));
  await projects.put(project({ code: 'Cr', name: 'Cernere', classification: 'internal', repoPath: 'E:/Secret/Cernere' }));
  await projects.put(project({ code: 'Mm', name: 'Memoria', classification: 'public', repoPath: 'E:/Secret/Memoria' }));
  // CountryRoad is LUDIARS's loop-test project: registered (internal) and even assigned to the GLab team in Actio,
  // but not in `related`, so the bypass must never show it.
  await projects.put(project({ code: 'Crd', name: 'CountryRoad', classification: 'internal', repoPath: 'E:/Secret/CountryRoad' }));
  const shares: ReadonlyArray<readonly [string, { total: number; done: number }, number]> = [
    ['glab', { total: 7, done: 2 }, 9],
    ['Vo', { total: 4, done: 1 }, 3],
    ['Cr', { total: 5, done: 5 }, 40],
    ['Crd', { total: 2, done: 0 }, 50],
  ];
  for (const [code, share, backlog] of shares) {
    await snapshots.put({
      projectCode: code,
      source: 'actio',
      sourceVersion: SOURCE_VERSIONS.actio,
      status: 'ok',
      subject: `actio:${code}`,
      data: glabActio(code, share, backlog),
      dataFetchedAt: NOW,
      attemptedAt: NOW,
      error: null,
    });
  }
  await crossSprints.put({ code: 'GLab', name: 'GLab', actioTeamId: 'team_g', related: ['glab', 'Cr', 'Vo', 'Gone'], registeredAt: NOW, updatedAt: NOW });
  const app = createApp({ ...deps, ...(enabled ? { glabBypass: { crossSprint: 'GLab' } } : {}) });
  return { app, crossSprints, snapshots, projects };
}

function get(path: string, accessLevel: AccessLevel = 'guest'): HttpRequest {
  const url = new URL(path, 'http://localhost');
  return { method: 'GET', path: url.pathname, query: url.searchParams, headers: {}, body: '', accessLevel };
}

function assertGuestOnly(body: string): void {
  assert.match(body, new RegExp(GUEST_LABEL.replace(/[()]/g, '\\$&')));
  assert.doesNotMatch(body, new RegExp(VIEWER_LABEL.replace(/[()]/g, '\\$&')));
  assert.doesNotMatch(body, /<form|<button|method="post"/i);
  for (const href of body.matchAll(/href="([^"]*)"/g)) {
    const target = href[1] ?? '';
    assert.ok(target === '#main' || target === '/glab' || target.startsWith('/glab/'), `link outside /glab: ${target}`);
  }
  assert.doesNotMatch(body, /E:\/Secret|summary\.(md|json)/);
}

/** Nothing of an internal or unrelated project, and no team-wide figure (they carry internal work). */
function assertNoInternal(body: string): void {
  assert.doesNotMatch(body, /Cernere|CountryRoad|\bCrd\b|\bCr\b|Memoria/);
  assert.doesNotMatch(body, /完了 6\/18|クリティカルパス|期限超過|人間 \d+ 件|未割付バックログ: 25|未割付バックログ: 4\d|team_g/);
}

describe('GLab bypass pages', () => {
  it('shows the public related projects only, linked inside /glab, with their own shares summed', async () => {
    const { app } = await glabApp();
    const res = await app.handle(get('/glab'));
    assert.equal(res.status, 200);
    assertGuestOnly(res.body);
    assertNoInternal(res.body);
    assert.match(res.body, /href="\/glab\/projects\/glab"/);
    assert.match(res.body, /href="\/glab\/projects\/Vo"/);
    assert.match(res.body, /公開プロジェクト 2 件/);
    assert.match(res.body, /公開プロジェクトの持ち分 \(合計\): 完了 3\/11/);
    assert.match(res.body, /未割付バックログ: 12 件 \(公開プロジェクトの合計\)/);
    assert.doesNotMatch(res.body, /Gone|Breviarium に未登録/);
    assert.equal((await app.handle(get('/glab/'))).status, 200);
  });

  it('says plainly when a public project works outside the team, and keeps the team sprint when only internal projects carry it', async () => {
    const { app, projects, snapshots, crossSprints } = await glabApp();
    // A clicker game: public, its own Cc team in Actio, so not in the GLab team.
    await projects.put(project({ code: 'ClkA', name: 'Clicker-A', classification: 'public', repoPath: 'E:/Secret/ClickerA' }));
    const outside = actio({ project: 'ClkA', teams: [actioTeam({ teamId: 'team_clk', teamName: 'Clicker' })] });
    for (const [code, data] of [['ClkA', outside], ['glab', actio({ project: 'glab', teams: [] })], ['Vo', actio({ project: 'Vo', teams: [] })]] as const) {
      await snapshots.put({ projectCode: code, source: 'actio', sourceVersion: SOURCE_VERSIONS.actio, status: 'ok', subject: `actio:${code}`, data, dataFetchedAt: NOW, attemptedAt: NOW, error: null });
    }
    await crossSprints.put({ code: 'GLab', name: 'GLab', actioTeamId: 'team_g', related: ['glab', 'Cr', 'Vo', 'ClkA'], registeredAt: NOW, updatedAt: NOW });
    const res = await app.handle(get('/glab'));
    assert.equal(res.status, 200);
    assertGuestOnly(res.body);
    assertNoInternal(res.body);
    assert.match(res.body, /Clicker-A<\/a> <code>ClkA<\/code> <span class="small muted">GLab のスプリントには入っていません/);
    assert.match(res.body, /Sprint 12/);
    assert.match(res.body, /公開プロジェクトのタスクは、このスプリントに入っていません。/);
    assert.match(res.body, /未割付バックログ: 0 件 \(公開プロジェクトの合計\)/);
    assert.doesNotMatch(res.body, /Clicker<|team_clk/);
    const page = await app.handle(get('/glab/projects/ClkA'));
    assert.equal(page.status, 200);
    assert.match(page.body, /GLab チームのスプリントには入っていません/);
  });

  it('shows a public related project read-only with its GLab share, case-insensitively', async () => {
    const { app } = await glabApp();
    for (const code of ['glab', 'GLAB', 'vo']) {
      const res = await app.handle(get(`/glab/projects/${code}`));
      assert.equal(res.status, 200, code);
      assertGuestOnly(res.body);
      assertNoInternal(res.body);
      // Section headings, not words: the guest page's own footnote names what it leaves out.
      assert.doesNotMatch(res.body, /<h2>スナップショットの鮮度|<h2>AI プレイテスト|<h2>検査とクラス|証跡<\/th>|スプリント全体/);
    }
    assert.match((await app.handle(get('/glab/projects/glab'))).body, /このプロジェクト: 完了 2\/7/);
  });

  it('404s internal (Cernere), unrelated, unregistered and malformed codes alike', async () => {
    const { app } = await glabApp();
    for (const code of ['Cr', 'cr', 'Mm', 'Gone', 'Nope', '%2F']) {
      const res = await app.handle(get(`/glab/projects/${encodeURIComponent(code)}`));
      assert.equal(res.status, 404, code);
      assertGuestOnly(res.body);
      assertNoInternal(res.body);
    }
  });

  it('never shows CountryRoad (Crd): outside related it is 404 and absent from the board, even when Actio puts it in the team', async () => {
    const { app } = await glabApp();
    for (const code of ['Crd', 'crd', 'CRD']) {
      const res = await app.handle(get(`/glab/projects/${code}`));
      assert.equal(res.status, 404, code);
      assert.doesNotMatch(res.body, /CountryRoad|Crd/i, code);
    }
    for (const level of ['guest', 'viewer', 'local'] as const) {
      const board = await app.handle(get('/glab', level));
      assert.equal(board.status, 200);
      assert.doesNotMatch(board.body, /CountryRoad|\bCrd\b/i, level);
    }
  });

  it('follows the register: a project removed from related is 404 on the next request', async () => {
    const { app, crossSprints } = await glabApp();
    assert.equal((await app.handle(get('/glab/projects/Vo'))).status, 200);
    await crossSprints.put({ code: 'GLab', name: 'GLab', actioTeamId: 'team_g', related: ['glab'], registeredAt: NOW, updatedAt: NOW });
    assert.equal((await app.handle(get('/glab/projects/Vo'))).status, 404);
    await crossSprints.remove('GLab');
    assert.equal((await app.handle(get('/glab'))).status, 404);
  });

  it('renders the guest page for every level and has no /glab routes when disabled', async () => {
    const { app } = await glabApp();
    for (const level of ['local', 'viewer'] as const) assertGuestOnly((await app.handle(get('/glab', level))).body);
    const { app: off } = await glabApp(false);
    assert.equal((await off.handle(get('/glab', 'local'))).status, 404);
    assert.equal((await off.handle(get('/glab/projects/Vo', 'local'))).status, 404);
  });
});

function rawGet(port: number, path: string, headers: Record<string, string>): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    const req = request({ host: '127.0.0.1', port, path, method: 'GET', headers }, (res) => {
      let body = '';
      res.setEncoding('utf8');
      res.on('data', (chunk: string) => (body += chunk));
      res.on('end', () => resolve({ status: res.statusCode ?? 0, body }));
    });
    req.on('error', reject);
    req.end();
  });
}

describe('GLab bypass through node:http', () => {
  it('judges the normalised path, so dot segments cannot leave /glab', async () => {
    const { app } = await glabApp();
    const server = createNodeServer(app, access, verifierOf('valid'), () => undefined, true);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address() as AddressInfo;
    try {
      const glab = await rawGet(port, '/glab', PUBLIC);
      assert.equal(glab.status, 200);
      assertGuestOnly(glab.body);
      for (const path of ['/glab/../projects/Cr', '/glab/%2e%2e/api/cross-sprints', '/glab/./../cross-sprints']) {
        const res = await rawGet(port, path, PUBLIC);
        assert.equal(res.status, 403, path);
        assert.match(res.body, /cloudflare_access_required/, path);
      }
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});
