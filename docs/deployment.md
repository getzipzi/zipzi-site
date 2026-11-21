# Deployment and rollback

## Current status

The canonical website is `https://zipzi2d.com`. The legacy `clwai.cn` host on the same server also serves an independently authenticated jobs application and API. Website deployment must preserve jobs, API, SSH, TLS and legacy assets.

**Production deployment is enabled for verified main pushes.** The owner approved using the existing root SSH identity in this repository's production environment and the reviewed Nginx migration. The root-owned receiver and protected routing are installed; no additional SSH key or account was created. A green verification job or saved artifact alone does not mean the website was deployed: check the deployment job's matching revision and verified receipt.

Do not change DNS, certificates, firewall rules, the new domain's filing, services or credentials during a static release. Never upload an existing private key without explicit approval for that destination and persistent access.

## Workflow boundary

CI verifies source, generated output, reproducibility, headless browser behavior and publication safety. Offline deployment tests run normally and as root in the disposable GitHub runner, using temporary fixtures without production connections.

The deployment job requires:

- A successful `verify` job in the same workflow run.
- Repository `getzipzi/zipzi-site`, event `push`, ref `refs/heads/main`.
- Repository variable `ZIPZI_DEPLOY_ENABLED` exactly `true`.
- Independently approved credentials, host pins, installed receiver and routing policy.

PRs, forks, manual workflow runs and product releases cannot run deployment. There is no `workflow_run`, `pull_request_target`, release trigger or cross-repository dispatch. Verification has no production secrets. Actions are pinned to full SHAs and checkout does not persist credentials.

Deployment downloads `zipzi-site-$GITHUB_SHA` from **the same `GITHUB_RUN_ID`**, using the read-only workflow token. It rechecks the clean source revision, exact inventory and all checksums without rebuilding. A GitHub API check rejects a revision that is no longer current main before any production request.

Main runs are not canceled mid-deployment. Deployment has a shared concurrency group with cancellation disabled; the receiver also holds a filesystem lock. GitHub may replace queued runs and does not guarantee their order, hence the additional revision check. See GitHub's [concurrency rules](https://docs.github.com/en/actions/how-tos/write-workflows/choose-when-workflows-run/control-workflow-concurrency) and [artifact download documentation](https://docs.github.com/en/actions/how-tos/manage-workflow-runs/download-workflow-artifacts).

## Production setup and maintenance

Authentication is separate from the installer. This installation uses the owner's explicitly approved existing root identity. **An unrestricted root SSH key gives the workflow root access; this application's fixed command does not restrict that key.** The client also supports a separately approved restricted identity, which would require a forced command, disabled forwarding and permission to invoke only the root-owned receiver. Changing identities is not part of routine website deployment.

The installed configuration follows these steps. Repeating or changing credentials, permissions or routing requires authorization for that change:

1. Complete the independently reviewed routing migration below, back it up, run `nginx -t`, gracefully reload and verify actual HTTP behavior. This is outside the CI deployer.
2. Install reviewed `protocol.py`, `receiver.py` and `ssh_gate.py` in `/usr/local/libexec/zipzi-site-deploy/`, root-owned and not group/world-writable. The gate must be executable. CI cannot replace these files.
3. Create private root-owned state and backup directories outside every public root. Copy `policy.example.json` to `/etc/zipzi-site-deploy/policy.json`, mode `600`, replacing placeholders with reviewed paths and SHA256 baselines. Keep `routing_approved: false` until the migration is approved and verified. Resolve configuration symlinks to their actual root-owned files for protected-file guards.
4. Configure an approved `production` environment restricted to the main branch. Store the specifically approved identity only as environment secret `ZIPZI_DEPLOY_SSH_KEY`. Configure environment variables `ZIPZI_DEPLOY_HOST=clwai.cn`, `ZIPZI_DEPLOY_USER`, and `ZIPZI_DEPLOY_KNOWN_HOSTS`. The last value is public host-key material verified through an existing trusted connection or console, never blind `ssh-keyscan` output. Private credentials must not be variables.
5. Only after validating every prerequisite, set repository variable `ZIPZI_DEPLOY_ENABLED=true`. Do not create an environment merely to make a skipped job green.

The client requires strict host verification, no agent forwarding, password fallback or interactive shell, no user's SSH config and one fixed remote command. Approved key material goes only into mode-600 temporary runner files removed when the client exits, never artifacts. Logs contain result categories and revisions, not keys or remote output.

To disable future deployment, remove or set `ZIPZI_DEPLOY_ENABLED` to `false`. Revocation also requires removing the approved secret and corresponding server access. Do not blindly delete or rotate a shared root identity used for human SSH access. Check an in-flight transaction's outcome before retrying.

## Independent routing prerequisite

The previous SPA fallback returned the homepage for robots, sitemap and unknown paths. Copying static files alone could not fix this. The separately approved Nginx migration provides:

- Plain-text robots, XML sitemaps and real 404s with the generated error page.
- Public HTTPS `www` redirects to the apex, preserving path/query and jobs/API host behavior.
- Immutable `/_astro/` resources while preserving `/assets/` and legacy files.
- A server-internal legacy jobs entry outside the public root, retaining authentication and SPA navigation. Its direct route must return 404. Preserve original entry and asset hashes.
- Unchanged API proxy, admin authentication and TLS.

The receiver cannot write Nginx configuration, install the legacy entry, reload services or relax permissions. It requires protected configuration/legacy hashes and actual HTTPS routing/authentication checks to pass **before any public write**. Setting `routing_approved: true` alone is insufficient. No migration is embedded in CI or the artifact.

## Static transaction and recovery

The protocol accepts a bounded uncompressed archive of regular files. It rejects traversal, absolute paths, duplicate members/JSON keys, links, special or operational files, wrong revisions, dirty builds and checksum mismatches. It never extracts archive paths to disk. Destinations are an explicit allowlist of page/error/SEO files, current brand images and hashed Astro assets. `/jobs`, `/api`, `/assets`, authentication files and server configuration are not destinations.

The receiver loads only its fixed root-owned policy. Requests cannot supply a path, shell command or policy override. Destination ancestors must be trusted, not writable by other users and free of symlinks. Unknown existing files and immutable-name collisions are rejected. These boundaries apply even when the receiver runs as root.

Under an exclusive lock, it verifies current managed files, protected configuration/legacy hashes, jobs/admin 401 authentication, API body, private internal route, canonical redirect and real 404. It creates a unique mode-700 backup outside public roots, copies managed files and verifies their bytes. A checksummed recovery journal precedes writes. Assets and supporting files are atomically replaced before `index.html`, which switches last. This is atomic per file, not an atomic replacement of the shared root.

Post-switch strict HTTPS checks require exact managed bytes, appropriate SEO MIME types and the generated error body with status 404. Protected routes and files are checked again. Only then is the revision committed and a matching receipt returned. On error, validated previous files are restored and health checks repeat. Hashed assets are retained for cached HTML; unrelated files and services are never removed or restored.

An interruption leaves `pending.json`; status reports `recovery_required`. The next accepted deployment recovers under the same lock before proceeding. The client sends one mutation; an uncertain result causes one status request, never a blind second deployment. Lost responses or incomplete recovery are not reported as success.

Manual rollback uses the fixed gate with a bounded request containing `protocol: 1`, `action: rollback`, the recorded transaction ID and `expected_commit`. It rejects a different revision, changed managed files or corrupt backups. Use the reviewed transport and recorded receipt. Keep private backups and old hashed assets; never run `rsync --delete` on the shared root.

Automated 401 checks verify access control, not the authenticated jobs UI. Exercise that UI separately when suitable credentials are authorized. Local tests do not establish production readiness: each deployment must pass the server guards and strict public HTTPS checks before it can report success.

## Domain migration (2026-11-06)

`zipzi2d.com` and `www.zipzi2d.com` use a separate certificate. The apex serves the website and www redirects to the apex. Legacy website requests redirect with their original path and query; jobs, API, legacy assets and the private jobs entry retain their existing routing and authentication. The new apex does not expose those backend services. The old certificate remains installed. HTTP ACME challenge paths remain available for renewal.

SSH deployment intentionally continues to use the existing pinned `clwai.cn` identity. Website health checks use the new apex; protected-service checks still use both old hosts. Canonical redirect checks cover all three alias hosts, SEO paths and query preservation. The reviewed Nginx checksum in the root-owned policy must be updated together with a routing change under the deployment lock. No credentials are moved or regenerated.

The server-side migration backup is `/var/backups/zipzi-site/domain-20261106T101500Z`; it includes the original Nginx configuration, receiver, policy, renewal configuration, deployment state and public files. Static release rollback uses the normal deployment transaction before restoring the old routing/receiver/policy together under the lock and validating Nginx. Do not overwrite a newer deployment with the migration snapshot.

The completion snapshot is `/var/backups/zipzi-site/domain-complete-20261106T111328Z` and contains the immediately preceding public files, routing, receiver, policy, deployment state and renewal configuration with a SHA256 inventory. The reviewed routing source is `tooling/deploy/nginx-domain-migration.conf`. The Nginx policy baseline after migration is `065046938a3e2a5ab8c9d3652bfc17fc68481e79fdc83847e71c46e96f69b476`. Public browser and social titles now use `Zipzi 2D`; the filing is `浙ICP备2026015551号-2`.

## Development dependency audit compatibility

The migration exposed GHSA-g3hv-75wg-m249 in the existing minimatch 10.2.6 development dependency. An exact `minimatch: 11.0.5` override fixes the audit without upgrading ESLint, TypeScript ESLint or runtime dependencies. Minimatch 11 removes the regex/AST APIs; the installed consumers use only `minimatch`, `Minimatch.match` (including partial matching), and `pattern`. These retained APIs were checked before applying the override. Node 24.16.0 satisfies the new Node engine requirement. ESLint's file inventory and diagnostics were compared before and after on all 32 source files; type, lint, build and regression checks validate the actual toolchain. Reassess this override when the upstream tools adopt minimatch 11 themselves.

## Website languages

The English main homepage is `/`, Simplified Chinese is `/zh-cn/`, and legacy `/en/` redirects to `/`. Japanese (`/ja/`), Traditional Chinese (`/zh-tw/`), and Korean (`/ko/`) each have a server-rendered static homepage and a localized noindex 404 document. The header language menu works without JavaScript; JavaScript additionally preserves section anchors when switching languages. Each homepage has its own canonical, localized descriptions and social image text, and reciprocal hreflang entries including the default fallback. The sitemap contains only the five public homepages.

Publishing these paths requires the independently installed receiver/protocol and Nginx routing to match the reviewed files in `tooling/deploy/`. The protocol adds exactly eight HTML paths, requires the complete localized set when any localized path is present, and still accepts the previous non-localized artifacts for rollback. Health checks use each language homepage URL and require exact bytes and HTTP 404 for each localized error document. Private service destinations remain excluded. The Nginx policy checksum must be updated under the deployment lock after backing up the prior site, state, receiver, protocol and policy. Localized error routes fall back to the original error page while the first language release is pending. Static publication then uses the existing verified-main CI workflow.

The receiver allows up to five minutes to receive the bounded archive, and the SSH client allows ten minutes for receipt plus health checks. Multilingual pages increase transfer size; the longer network deadline does not change the eight-MiB archive cap, file allowlist, checksum checks or rollback rules. The deployment job remains limited to fifteen minutes.

## English main site (2026-11-08)

English now owns the root homepage, default error page and x-default. Simplified Chinese moves to `/zh-cn/`. Legacy `/en/` is a noindex redirect with a canonical root link; its English error page is retained for existing routing and rollback. The sitemap contains only the five canonical homepages.

The protocol additionally allows exactly `zh-cn/index.html` and `zh-cn/404.html`, requires both together with the existing localized files for new releases, and continues accepting complete earlier language releases for rollback. The server protocol and Chinese Nginx error routes were backed up and installed under the deployment lock. The Nginx policy baseline is `529983378e50b763ecfc5e002470fcfb5210781cb7d3005fb57791b1be5aaf19`; the pre-change backup is `/var/backups/zipzi-site/ci/english-main-20261108T095531Z`. Other routes, authentication and credentials are unchanged.

## Simplified Chinese guide (2026-11-21)

The canonical guide lives at `/zh-cn/guide/`. Seven historical topic URLs redirect to their respective sections. The server protocol allows the eight corresponding HTML files, and the receiver creates their nested directories under the deployment lock. The previous receiver and protocol are backed up in `/var/backups/zipzi-site/ci/guide-receiver-20261121T064820Z-1x4nvizo`.
