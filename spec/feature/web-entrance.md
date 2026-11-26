# Web 公開入口 (Cloudflare Access 越しの Internal 公開) {#SPEC-br-web-entrance}

価値: BR-UX-4 (Internal 公開は Access 検証済みの閲覧専用)。所属ドメイン: platform-foundation
(`src/adapters/config/**`、`src/adapters/http/**`、`tests/adapters/**`、`contracts/**`)。
タスク参照: `actio:61b903ea-812b-42ef-a156-a6bd28433227`、GLab 公開は `actio:012995dc-8058-418f-9343-7fd508f4a401`
(本文は Actio が正本)。

**以下の受入条件は単体テストで確認した。実際の Cloudflare Tunnel / Access 経由での確認は未実施。**

## 経路

```
ブラウザ ──https://br${DOMAIN_ROOT}──▶ Cloudflare Access (Allow ポリシー)
        ──▶ Cloudflare Tunnel (同じ機械の cloudflared、Host 保持)
        ──▶ http://127.0.0.1:4370 (Breviarium、loopback 待受のまま)
```

- Breviarium は従来どおり loopback (`BREVIARIUM_HOST`) だけで待ち受ける。公開経路は同じ機械の cloudflared が
  loopback へ転送するだけで、待受アドレスは広げない。
- CF 側の設定 (tunnel の public hostname・Access application・Allow ポリシー・AUD) は人間が行う。手順は README「公開手順」。

## 設定

| 変数 | 内容 | 不正時 |
|---|---|---|
| `LUDIARS_ALLOWED_HOSTS` | 公開 Host (Excubitor の global env。catalog では上書きせず `required_env` に宣言) | ConfigError |
| `BREVIARIUM_PUBLIC_URL` | 公開 HTTPS origin。catalog の `frontend_url` と同じ YAML anchor (`https://br${DOMAIN_ROOT}`) | path・credentials・query・fragment・末尾 `/`・http は ConfigError。空は未設定 |
| `BREVIARIUM_CF_ACCESS_TEAM_DOMAIN` | `<team>.cloudflareaccess.com` (スキームなし) | 形式違反・片方だけは ConfigError |
| `BREVIARIUM_CF_ACCESS_AUD` | Access application の AUD (64 桁 hex) | 同上 |
| `EXCUBITOR_SERVICE_CONFIG_JSON` | Excubitor のサービス設定。`cloudflareAccess.{teamDomain,audience}` を読む | 壊れた JSON・片方だけは ConfigError |

- 明示の 2 env のどちらかがあれば、その組だけを使う (保存設定で片方を補わない)。無ければ `EXCUBITOR_SERVICE_CONFIG_JSON` を読む。
- team と AUD は公開識別子だが、catalog・spec・タスクには値を書かない (Excubitor の設定か env で渡す)。
- Access 未設定でも起動する。そのとき loopback 以外の要求は 503 `cloudflare_access_not_configured` になる。

## Host / Origin (`web-access.ts`・`host-origin-guard.ts`)

- Host: 自身の loopback authority (`127.0.0.1:<port>` / `localhost:<port>` / `[::1]:<port>`) と `LUDIARS_ALLOWED_HOSTS`。
  公開 Host は `LUDIARS_ALLOWED_HOSTS` で受ける。`BREVIARIUM_PUBLIC_URL` から Host は増やさない。
- Origin: 送られてきたときだけ見る。loopback の origin と `BREVIARIUM_VIEWER_ORIGINS` (完全一致の別集合)、
  または **要求 Host が同じ authority のときだけ** `BREVIARIUM_PUBLIC_URL` の origin。
  同じ許可ドメインの別サブドメインから公開 origin で書き込む要求は通さない。
- Host のドメイン許可 (先頭 `.`) を Origin の許可へ広げない。

## Cloudflare Access (`cloudflare-access-*.ts`)

判定の順序は `node-server.ts` → `request-admission.ts` で固定: **Host/Origin → GLab 公開 → Access → アクセスレベル → 本文 → Router**。
画面・API・health・書き出しに例外は無い (例外は下の「GLab 公開」の `/glab` 配下の読み取りだけ)。

| 要求 | 結果 |
|---|---|
| Host が自身の loopback authority、かつ `cf-*` / `x-forwarded-*` / `forwarded` ヘッダーなし | Access を要求しない (`local`) |
| それ以外 (公開 Host、Host なし、転送ヘッダー付きの loopback Host) | `Cf-Access-Jwt-Assertion` 必須 |
| Access 未設定 | 503 `cloudflare_access_not_configured` |
| JWT 欠落 | 403 `cloudflare_access_required` |
| JWT 不正 (署名・alg・kid・iss・aud・exp・nbf・長さ 16 KiB 超) | 403 `cloudflare_access_invalid` |
| 鍵 (JWKS) を取得できず判定できない | 503 `cloudflare_access_unavailable` |
| 検証済み | `viewer` |

- 検証は node:crypto のみ (実行時依存なし、Elegantia `cf-jwt.ts` / `cf-access.ts` と同じ方式): RS256 署名、
  `iss` = `https://<team>`、`aud` に設定の AUD を含む、`exp` が未来、`nbf` があれば過去。`alg` が RS256 以外・`kid` なし・
  `crit` 付きは不正。
- 鍵の取得先は設定した team の `/cdn-cgi/access/certs` だけ。JWT の `jku` / `iss` を取得先に使わない。
  取得は 5 秒で打ち切り、10 分キャッシュ、未知の `kid` の再取得は 60 秒に 1 回。同時の取得は 1 本にまとめる。
  取得に失敗したら直前の鍵を使い続け、その鍵で判定できない (鍵なし・未知の `kid`) ときは 503。
- JWT・claims・検証中の例外をログに出さない。検証不能時のログは固定文「Cloudflare Access verification unavailable」だけ。
- 転送ヘッダーは検査を強めるだけで、信頼の根拠にしない (Tunnel が Host を 127.0.0.1 に書き換えても `cf-*` で Access を要求する)。
- **JWT なしで loopback 以外を開くのは、下の「GLab 公開」の `/glab` 配下の読み取りだけ** (2026-11-26 neco 指示で改定。
  それまでは「JWT なしで loopback 以外を開くモードは作らない」)。

## アクセスレベル (`access-level.ts`)

| レベル | 条件 | 許可 |
|---|---|---|
| `local` | 上表の「Access を要求しない」要求 | 全操作 |
| `viewer` | Access 検証済み | GET / HEAD のみ。POST / PUT / DELETE などは本文を読む前に 403 `read_only_viewer` |
| `guest` | GLab 公開 (下節) の条件を満たす要求 | `/glab` 配下の GET / HEAD のみ (それ以外の要求は guest にならない) |

- viewer の画面: 登録フォーム・「全ソースを更新」・ソース別の更新ボタン (操作列)・登録の編集/削除を出さない。
  ヘッダーに「閲覧のみ (Cloudflare Access)」を出す。
- viewer も `summary.md` / `summary.json`、`GET /api/**`、`GET /health` は取得できる。
- 利用者の絞り込みは Access の Allow ポリシーが担う。Breviarium は検証済み JWT の利用者を一律 viewer にし、email などの claims は読まない。

## GLab 公開 (Access なしの暫定閲覧経路) {#glab-bypass}

neco 指示 (2026-11-26):「Br は GLab のプロジェクトのみバイパスで確認できるパスを用意する (まだ Cr や GLab-Hub を正式に運用
できないので)」。正式な入口 (Cernere 認証 / GLAB-Hub) が運用に入るまでの **暫定** 経路で、外す手順を「復旧」に書く。

### 対象

- 横断スプリント ([cross-project-sprints](cross-project-sprints.md)) のうち、設定で指定した 1 件 (GLab = Actio チーム
  `team_2065c62d39bc4972bdb1b65e685f077c`) と、その `related` に登録されたプロジェクト。
- `related` は要求のたびに登録台帳 (`data/cross-sprints.json`) から読む。コードにプロジェクトを書かない。台帳から外した
  プロジェクトは次の要求から 404。
- **表示範囲は `related` の登録だけ**。Actio のチーム割当・プロジェクトの所属・Breviarium への登録から自動で広げない
  (Actio で GLab チームに割り当てられていても、`related` に無ければ出さない)。
- **`related` のうち `classification = public` のプロジェクトだけ** (neco 2026-11-26: internal は見せない)。internal
  (Cernere など)・Breviarium に未登録のコードは一覧に出さず、`/glab/projects/<code>` は 404。
- **件数に internal の持ち分を混ぜない**。Actio のチーム集計 (スプリント全体の件数・クリティカルパス・人間/AI・期限超過・
  クラス・チーム全体の未割付バックログ) は internal の作業を含むので出さない。代わりに public の各プロジェクトの持ち分
  (スプリント内 完了/件数・未割付バックログ) とその合計だけを出す。
- スプリント名・ゴール・日付・経過・計画中のスプリントは **チーム共通の事実** なので、関連のうちチームを持つ最新の
  スナップショット (internal を含む) から取る。public のプロジェクトがどれも GLab チームに入っていなくても (例: 各自の Cc
  チームで動く Clicker)、GLab のスプリントと節目は見える。internal のスナップショットからプロジェクト別の値は使わない。
- チームに入っていない public プロジェクトは「GLab のスプリントには入っていません (タスクはこのチームの外で管理)」と書き、
  0/0 の持ち分を出さない。public の持ち分が 0 件なら「公開プロジェクトのタスクは、このスプリントに入っていません」と出す。
- **CountryRoad (`Crd`) は見せない** (neco 2026-11-26「カントリーロードは LUDIARS でのループテスト用なので見えてはいけない」)。
  Breviarium には internal で登録済みだが `related` に入れない。`/glab/projects/Crd` は 404、`/glab` の画面にも名前・code を出さない。
  `related` に Crd を足す変更は neco の確認なしに行わない。

### 設定 (`glab-bypass-config.ts`)

| 変数 | 内容 | 不正時 |
|---|---|---|
| `BREVIARIUM_GLAB_BYPASS_SPRINT` | 公開する横断スプリントの code (例 `GLab`)。空・未設定は無効 | code の形 (英字で始まる英数字 1〜16 文字) でなければ ConfigError |
| `EXCUBITOR_SERVICE_CONFIG_JSON` | `glabBypass.crossSprint` を読む (上の env が優先)。`glabBypass` が無い・`null` は無効 | 形が違えば ConfigError |

**既定は無効**。無効のときは `/glab` のルート自体を登録せず、入口の判定も従来と同じ (`/glab` も 403 / 503)。
health の `access.glabBypass` だけが `disabled` と出る。

### 判定 (`glab-bypass-guard.ts`、`request-admission.ts`)

次をすべて満たす要求だけを `guest` にする。1 つでも欠ければ従来の Access 判定へ進む。

1. GLab 公開が有効。
2. Host/Origin の判定を通った (許可外の Host・Origin は従来どおり 403)。
3. loopback 以外 (= Access を要求する要求。公開 Host、または転送ヘッダー付き)。
4. `Cf-Access-Jwt-Assertion` ヘッダーが **無い** (空文字でも「ある」とみなし、従来どおり検証する)。
5. メソッドが GET / HEAD。
6. 正規化済みのパス (`URL` で `.` / `..` / `%2e%2e` を解決した後。Router と同じ値) が `/glab` か `/glab/` で始まる。

- JWT がある要求は従来どおり検証し、有効なら `viewer`、不正なら 403 `cloudflare_access_invalid`。**guest へ落とさない**。
- `/glab` 以外 (`/`・`/projects/**`・`/cross-sprints/**`・`/api/**`・`summary.*`・`/health`)、書き込みメソッドは従来どおり
  Access を要求する。
- Access 未設定 (503 の状態) でも guest の条件を満たす要求は通す。
- `cf-*` ヘッダーは検査を強めるだけ (loopback を guest / viewer に下げる方向にしか働かない)。偽の `cf-access-*` で他の経路は開かない。

### 画面 (`glab-bypass-routes.ts`、`html/glab-guest-pages.ts`)

| パス | 内容 |
|---|---|
| `GET /glab` | 指定した横断スプリントの公開版 (`buildPublicCrossSprintBoard`): スプリント (名前・ゴール・日付・経過・公開プロジェクトの持ち分の合計)・計画中・未割付バックログ (公開の合計) と「関連」(public のプロジェクトとその持ち分)。リンク先は `/glab/projects/:code` |
| `GET /glab/projects/:code` | public の関連プロジェクトの閲覧画面: 状態・HEAD・ツール別クラスと、GLab チームでのそのプロジェクトの持ち分 (完了/件数・経過・計画中・未割付バックログ) |
| 上記以外 / `related` 外 / internal / 未登録 | 404 (どれに当たるかを区別しない) |

- アクセスレベルに関わらず同じ guest 表示にする (ローカルから開いても公開時の見え方を確認できる)。
- ヘッダーに「閲覧のみ (GLab 公開)」。メニューとリンクは `/glab` 配下だけ。
- 出さないもの: 登録・更新・編集・削除のフォームとボタン、検査の証跡 (ローカルパスを含みうる)、ソースの鮮度表とエラー本文
  (URL・パスを含みうる)、AI プレイテスト (ゲームの内容)、`summary.*` へのリンク、ローカルパス、Actio チーム id、
  PDCA / スタートアップ / アナライズの区画 (根拠にスプリント全体の件数が入るため)、チーム全体の集計 (上記)。
  BR-UX-4 (タスク本文を持たない) を保つ。
- **外部リンク** (Praeforma / Anatomia / Actio で開く) は出さない。リンク先は Cloudflare Access の Allow の内側にあり、
  guest は開けない (開けないリンクを並べない)。

### CF 側 (人間の作業)

Access application に **`br.<domain>/glab` の path だけ** を対象にした Bypass ポリシー (または path 付きの別 application を
Bypass) を置く。サイト全体を Bypass にしない。手順は README「公開手順」。Breviarium 側は CF の設定を信頼の根拠にせず、
上の判定を単独で行う (CF の Bypass を広げすぎても `/glab` 以外は開かない)。

## health

`GET /health` の `access.cloudflareAccess` は `configured` / `not_connected`。team・AUD・公開 URL は出さない。
`access.glabBypass` は `enabled` / `disabled` (横断スプリントの code は出さない)。
Excubitor の health (`http://127.0.0.1:4370/health`) は loopback なので従来どおり Access なしで届く。

## 不変条件

- JWT なしで開くのは GLab 公開の `/glab` 配下の GET / HEAD だけ。それ以外は未設定 503、欠落・不正 403、検証不能 503。
- JWT 付きの要求は必ず検証する (不正な JWT を guest に落とさない)。
- guest は `/glab` 以外に届かず、書き込めず、画面にフォーム・外部リンク・ローカルパスを出さない。
- GLab 公開が無効のときは入口と画面が従来と同じ (health の `access.glabBypass` を除く)。
- Host 許可を Origin 許可へ広げない (公開 origin は同じ Host の要求にだけ効く)。
- viewer は書き込めない (GET / HEAD 以外は 403、画面にも書き込みフォームを出さない)。
- 待受は loopback のまま。

## 復旧

`BREVIARIUM_PUBLIC_URL` と Access の設定 (明示 env または Excubitor のサービス設定) を外して再起動すれば、
公開 origin が消え、loopback 以外の要求は 503 になる (= loopback のみの運用に戻る)。
CF 側で tunnel の public hostname を外せば外部からの経路自体がなくなる。

**GLab 公開を外す** (正式な入口の運用開始後、または不要になったとき):

1. Excubitor のサービス設定から `glabBypass` を消す (または `BREVIARIUM_GLAB_BYPASS_SPRINT` を外す) → Excubitor から再起動。
   health の `access.glabBypass` が `disabled` になり、`/glab` は 403 (Access 未通過) / 404 (ローカル) になる。
2. CF 側で `/glab` の Bypass ポリシー (または path 付き application) を削除する。
3. コードごと消すときは、この節を実装した PR を revert する (`glab-bypass-*`・`glab-guest-pages.ts`・C-50 と、
   `request-admission.ts` の guest 判定 1 行・`AccessLevel` の `guest`)。

## 受入条件

| ID | 条件 | 確認 |
|---|---|---|
| E-1 | 片方だけ・不正な Access 設定と不正な `BREVIARIUM_PUBLIC_URL` は起動時 ConfigError。JSON 経路を読み、明示 env が優先 | `tests/adapters/cloudflare-access-config.test.ts`、C-16 / C-17 |
| E-2 | 公開 origin は要求 Host が同じ authority のときだけ許可 | `tests/adapters/service-operation.test.ts`、C-12 |
| E-3 | 未設定 503 / 欠落 403 / 不正 403 / JWKS 不能 503、loopback は素通し、`cf-*` 付き loopback は要求 | `tests/adapters/cloudflare-access-guard.test.ts`、C-19 |
| E-4 | テスト内で生成した RSA 鍵で署名した JWT を偽 JWKS で検証 (署名・alg・iss・aud・exp・nbf・kid・キャッシュ・鍵更新・`jku` 無視) | `tests/adapters/cloudflare-access-token.test.ts`、C-18 |
| E-5 | viewer の GET は許可、POST / PUT / DELETE は 403 `read_only_viewer` | `tests/adapters/cloudflare-access-guard.test.ts`、C-20 |
| E-6 | viewer の画面に書き込みフォームがなく「閲覧のみ (Cloudflare Access)」を表示、summary は取得可 | `tests/adapters/http-app.test.ts`、C-21 / C-22 |
| E-7 | health の `access.cloudflareAccess` は設定に従い、team・AUD・URL を出さない | `tests/adapters/http-app.test.ts`、C-13 |
| E-8 | 実 CF (Tunnel + Access) 経由で HTML・API の表示と未認証の拒否を確認 | **未実施** (CF 側の設定後、人間の許可を得て行う) |
| E-9 | GLab 公開は既定で無効、env / Excubitor 設定で有効、不正な code は ConfigError、health は code を出さず `enabled` / `disabled` | `tests/adapters/glab-bypass.test.ts`、C-13 |
| E-10 | 有効時だけ公開・JWT なし・GET / HEAD・`/glab` 配下が guest。無効時は従来と同じ応答。prefix 外・書き込み・`/api/**`・`summary.*`・`/health` は従来どおり拒否 | `tests/adapters/glab-bypass.test.ts`、C-50 |
| E-11 | JWT 付き (空・不正を含む) は guest に落ちず従来どおり検証。偽の `cf-*` で他の経路が開かない。`..` / `%2e%2e` で `/glab` を抜けられない (実ソケット) | `tests/adapters/glab-bypass.test.ts`、C-50 |
| E-12 | `/glab` と related の public プロジェクトだけ 200、related 外・未登録は 404、台帳の変更が次の要求に効く。画面にフォーム・`/glab` 外のリンク・ローカルパス・summary が無く「閲覧のみ (GLab 公開)」を表示 | `tests/adapters/glab-bypass.test.ts` |
| E-15 | related の internal (Cernere) は一覧に出ず `/glab/projects/Cr` は 404。件数は public の持ち分の合計 (チーム全体の件数・クリティカルパス・期限超過・チームの未割付合計・チーム id を出さない) | `tests/adapters/glab-bypass.test.ts` |
| E-16 | チーム外の public プロジェクト (Clicker) は「スプリントには入っていません」と出て 0/0 を出さない。チームを持つのが internal だけでも、スプリント名・日付は出て件数は 0 のまま | `tests/adapters/glab-bypass.test.ts` |
| E-13 | CountryRoad (`Crd`、internal 登録・Actio で GLab チームに割当済みの状態) は `related` 外なので `/glab/projects/Crd` が大文字小文字を問わず 404、`/glab` の画面にも名前・code が出ない | `tests/adapters/glab-bypass.test.ts` |
| E-14 | 実 CF 経由で `/glab` が Access なしで開き、`/` や `/api/**` は従来どおり Access を求めることを確認 | **未実施** (CF の Bypass ポリシー作成後、人間が確認する) |
