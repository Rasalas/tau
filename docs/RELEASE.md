# Releasing Tau

Tau ships as an installable app built by [electron-builder](https://electron.build).
`tooling/electron-builder.yml` is the whole configuration, so every call passes
`-c tooling/electron-builder.yml` (the `dist` scripts do); `package.json` holds the
version, and the version in an installed app is what the updater compares
against the release feed.

## Two artifacts, one tag

A release carries two versioned things: the **core app** and **`@tau/kits`**,
the distribution of bundled kits it ships ([ADR 0014](adr/0014-bundled-kits-are-packages.md)).

| | version in | raise it when |
|---|---|---|
| core app | `package.json` | anything under `src/`, the host protocol or a dependency changed |
| `@tau/kits` | `kits/package.json` | a kit was added, removed, or changed enough that a user would notice |

They move independently and are shipped together: `npm run build` compiles
`kits/` into `dist-kits/`, one tag builds the installer around both, and an
installed Tau always runs the exact set its core release was built with. There
is no separate kits download today, so a kits-only change still needs a core
tag to reach anyone.

The order between them is fixed by `engines.api`. Core owns
`EXTENSION_API_VERSION` (`src/shared/extension-compat.ts`) and is the only side
that raises it; the kits declare the line they build against, in
`kits/package.json` and in every `tau-extension.json`. A kit that asks for API
this core does not have stays off on both sides with the reason in Settings →
Inspector, so API always lands in a core release first and the kits that use it
follow. `src/shared/kits-boundary.test.ts` fails when the two drift apart.

[ADR 0015](adr/0015-core-and-distribution.md) records what changes if the
distribution ever moves to its own repository — what each side would pin, and
the release order that keeps a wrong pairing from shipping.

## Cut a release

1. Land everything the release should contain on `main`.
2. Raise `version` in `package.json` and commit it. Raise the one in
   `kits/package.json` too when the shipped kits changed (above). `npm run
   build` writes it into `dist-kits/manifest.json`, and Settings → Diagnostics
   shows it beside Tau's own version, which is the quickest check that the
   artifact carries the version you meant.
3. Tag the commit and push the tag:

   ```bash
   git tag v0.2.0
   git push origin main v0.2.0
   ```

`.github/workflows/release.yml` runs on any `v*.*.*` tag. It builds on
GitHub-hosted runners with `--publish never`: macOS arm64 and macOS x64 on a
`macos-26` runner each, signed and notarized side by side, Linux x64
(`ubuntu-24.04`), Windows x64 (`windows-2025`), and the phone apps ([Phone
apps](#phone-apps)). A `sign` job merges the two Mac builds' `latest-mac.yml`
into one and signs each platform's `latest*.yml`
with the secret `TAU_RELEASE_SIGNING_KEY` ([Update feeds](#update-feeds)), then
one job publishes every artifact, the Android APK, the `.sig` files and `LICENSE` twice. One
copy is a GitHub Release named after the tag in `Rasalas/tau`, the other the
same release in `Rasalas/tau-releases`, where installed apps look, together
with the [fixed download names](#fixed-download-names)
([Where releases are published](#where-releases-are-published)). Without the
signing secret, the publishing app's secrets or the phone apps' keys the run
fails in `preflight`, before it builds. Every secret lives in the environment
`release` ([Runners and environments](#runners-and-environments)).

The desktop builds also package portable remote hosts, with a separate
Linux ARM64 job. Before uploading an archive, each job extracts it into a
temporary directory and checks its embedded CLI, native PTY dependency and
authenticated host protocol with isolated state. Publishing requires all five
host feeds, their signatures and the exact archives they name. The Windows
portable ZIP has no differential-update blockmap.

The tag drives nothing but the release name. If it does not match
`package.json`, the artifacts carry the version from `package.json` and the
updater will compare against that one. Keep them equal.

4. Once the release is published, update the package managers
   ([Package managers](#package-managers)).

### Weekly stable candidates and urgent fixes

Actions → **Stable candidate** prepares a release PR on Tuesdays at 10:15
Europe/Berlin, including summer/winter time. GitHub may start scheduled runs
later when its runners are busy. It opens nothing when only documentation,
tests, workflow files or version numbers changed since the latest stable.

A new candidate requires successful `ci.yml` and `performance.yml` runs on
the exact source commit, from `push` or `workflow_dispatch`. Otherwise it
skips preparation and names the missing successful workflows and commit in
the Actions summary. The PR body records the source commit's green CI status;
the candidate branch still runs its own checks before approval.

The PR contains the next patch version in `package.json` and
`package-lock.json`, a kits patch when shipped kits changed, and proposed
release notes in its body. A deliberate version bump already on `main` is
kept. `RELEASE_REVIEWER` names the reviewer and assignee; it defaults to the
repository owner, `Rasalas`. Requesting review and assigning the PR puts it in
the person's GitHub notifications. Email and mobile push depend on their own
GitHub notification settings; the workflow does not change those settings.

There is at most one open candidate. Each subsequent Tuesday adds an
`@Rasalas` reminder to that PR, using `RELEASE_REVIEWER` when configured.
Its branch is not rewritten, so an ongoing review is preserved. Close a
candidate to defer it; a later run can prepare a fresh one. A manual run can
also recreate a candidate after a newly landed hotfix, by closing the old PR
first. Candidates for versions already released by hand are closed as obsolete.

**Merging the candidate is the publishing approval.** Before merging, confirm
CI and performance checks are green and try the relevant flows in an isolated
Tau instance. Give larger changes at least a day of nightly use. An urgent,
focused regression fix may go out immediately after its targeted checks.
Leaving a PR open or closing it without merging publishes nothing.

After a candidate is merged by a maintainer, the workflow validates that only
version fields changed, creates `v<version>` on that exact merge commit and
explicitly dispatches `release.yml` on the tag. The release workflow still
runs its existing verification, signing and upload gates. This explicit
dispatch is necessary because tags created with `GITHUB_TOKEN` do not trigger
another workflow through a push event. A failed release can be retried through
Actions → Release → Run workflow on the existing tag, with `publish=true`.
Successful or still-running releases are not dispatched again by retrying the
candidate workflow. Published stable release notes come from GitHub's source
history, as with manually tagged releases.

For a hotfix, run **Stable candidate** manually on `main` at any time. Its
optional `version` input allows a minor/major release; leaving it blank uses
the next patch. A different version cannot replace an open candidate silently.
The same review and merge path applies, with no wait until Tuesday.

Nightly and stable publishing runs share a concurrency queue, including their
mobile uploads. They can be started immediately after each other; runs wait
without cancelling the running release or replacing a pending one. Builds
from non-publishing feature branches use separate groups.

The repository's Actions setting **Allow GitHub Actions to create and approve
pull requests** must be enabled for candidate PR creation. This workflow
creates PRs and requests human review; it never approves or merges a PR.
The jobs use narrowly scoped `GITHUB_TOKEN` permissions and explicitly
dispatch candidate CI and performance checks, so they do not rely on push or
PR events from the workflow token.

### How long a release takes

About a quarter of an hour from the tag to the published release; 0.7.14 took
35 minutes, 9 of them in `verify` and 23 in one Mac job that built and notarized
both apps one after the other.

| Job | When | About |
|---|---|---|
| `gate`, `preflight` | first | 1 min |
| `verify` | only when CI has not passed on the commit, beside the builds | 9 min |
| macOS arm64, macOS x64 | side by side | 12 min each, most of it Apple's notarization |
| Windows, Linux | side by side | 8 and 5 min |
| `android` | side by side | 8 min |
| `sign`, `release` | after the builds | 3 min |
| `ios` | beside the rest; the release does not wait for it | 15 min, then TestFlight's processing |
| `play` | after `release` | 1 min |

The Mac, Windows, Linux and `verify` times are those of 0.7.14; the rest are
estimates until a release has run them.

**`verify` is skipped when CI already passed on the commit.** The gate asks the
API for the runs of `ci.yml` and `performance.yml` on exactly the tagged commit
(`scripts/packaging/verified-commit.mjs`, with `actions: read`). Only a
successful `push` or `workflow_dispatch` run counts; a pull request's run
tested a merge commit, not this one. CI runs everything `verify` does and
more, so a second pass would only repeat it. The usual order gets the skip:
land on `main`, wait until CI and the performance gates are green, then tag.

When they have not passed (still running because main and the tag went up
together, red, or missing), `verify` runs as it always did: lint, typecheck
and the whole suite. It runs beside the builds, not before them, and `sign`
and `ios` wait for it, so nothing is signed, published or uploaded from a
commit that failed; only the build minutes are spent. An API error counts as
not passed.

## Build all platforms without publishing

`workflow_dispatch` runs the same build jobs on a branch, with no tag
and no release. Use it to prove all three platforms still build, which no
ordinary pull request or push to `main` does, before cutting a real release:

```bash
gh workflow run release.yml --ref my-branch -f publish=false
gh run watch                # or: gh run view --log-failed
gh run download --dir /tmp/artifacts
```

The `release` job stays skipped unless the ref is a tag starting with `v` or
`publish` is `true`, so a dispatch with `publish=false` cannot attach anything
to a GitHub Release in either repository, and never asks for a token for
`Rasalas/tau-releases`; the `tau-*` artifacts (the installers, the Android APK,
and `tau-feeds` with the merged `latest*.yml`) land as workflow run artifacts
instead, good for a day. The phone apps build too: `android` makes the App
Bundle (artifact `play-bundle`) and the APK, `ios` archives. Neither uploads to
a store; `play` runs only after a published release, and `ios` uploads only
for a tag or `publish`. The `push` trigger above only
ever delivers `v*.*.*` tags; the `v`-prefix check on `release` is what keeps a
`workflow_dispatch` run against some other tag from also publishing.

A dry run on a branch runs in the environment `release-dry-run`, which holds
no secrets: the Mac apps come out unsigned, the `sign` job warns and leaves
the feeds unsigned, the APK is named `Tau-<version>-unsigned.apk`, and the iOS
app is archived without signing. A dry run dispatched on `main` runs in
`release` like a real one: the Mac apps are signed and notarized, `sign` signs
the three feeds, checks them against the keys the commit ships, and uploads
them with their signatures as `tau-feeds`, the APK and App Bundle are signed
with the upload key, and the iOS archive is signed through the App Store
Connect key, so it also shows that the secrets are right. A missing
`latest*.yml` fails the job either way.

A build job that fails uploads a `diagnostics-<platform>` artifact
alongside it — `release/builder-debug.yml` (electron-builder's own verbose
log, enabled for every Package step via `DEBUG=electron-builder`) plus
whatever npm wrote under its cache's `_logs/`. The name keeps it out of the
`tau-*` pattern the release jobs publish. On a public repository anyone can
download it, so look at one before trusting that it holds no secret.

## Install a release on this Mac

```bash
npm run install:mac                    # the latest release
npm run install:mac -- --version v0.1.1
npm run install:mac -- --open          # and launch it
npm run install:mac -- --local         # build this checkout as Tau Dev instead
```

`scripts/install-mac.mjs` reads the release's `latest-mac.yml` from the
public `Rasalas/tau-releases` over HTTPS, without a login, and refuses it
without Tau's release signature (`latest-mac.yml.sig`). It downloads the
`.dmg` for this machine's architecture and keeps it only when it matches the
SHA-512 the feed lists. A tag released before `tau-releases` existed (0.7.13
and older) falls back to `gh` and `Rasalas/tau-private`, which it must be able
to read (`gh auth status`). It then quits a running Tau, replaces
`/Applications/Tau.app`, and removes the `com.apple.quarantine` attribute — the mark Gatekeeper uses to
block an unsigned download, which is why an unsigned Tau otherwise needs
right-click → Open on first launch. With `--local` it builds this checkout
as Tau Dev instead (`tooling/electron-builder.dev.mjs`, `--dir`), checks that
the bundle is `de.tbuck.tau.dev` and carries no `app-update.yml`, quits a
running Tau Dev by its bundle id and installs `/Applications/Tau Dev.app`
beside Tau. Tau Dev has its own data, ports and `~/.tau-dev` and never
updates itself ([install.md](install.md#tau-dev-a-build-of-this-checkout-beside-tau)).

## Build one locally

```bash
npm run dist          # this machine's platform and architecture
npm run dist:mac      # or :linux, :win
```

Each runs `npm run build` first and writes to `release/`, which is not in Git.
Stop a running `npm run dev:instance` of the same worktree first: while it
runs, its `.tau-dev/userdata` holds dangling `Singleton*` symlinks and
electron-builder aborts on the first one it cannot `stat`.
`npm run dist:mac -- --arm64 --x64` builds both Mac apps, which the release builds on two runners.
macOS produces a `.dmg` and a `.zip`, Linux an `.AppImage` and a `.deb`,
Windows an NSIS `.exe`. Cross-building macOS from another platform is not possible; Linux and
Windows builds need their own runners for the same reason Tau ships a native
esbuild binary.

### Two Mac architectures from one `node_modules`

The arm64 runner's `npm ci` installs the optional platform packages for arm64
only: esbuild's binary, rollup's and xa11y's. Before each Mac architecture is
packed, electron-builder's `beforeBuild` hook
(`scripts/packaging/mac-architectures.mjs`) unpacks the ones npm skipped, at
the version and integrity `package-lock.json` pins, fetched through `npm pack`.
`files` in `tooling/electron-builder.yml` then drops the other architecture's platform
packages and every `prebuilds/<platform>-<arch>` folder that is not the app's
own, and the `afterPack` hook fails the build when a Mach-O file in the app
cannot run on its architecture. The x64 app therefore holds only x64 or
universal native files, and the arm64 app only arm64 or universal ones.

On Apple silicon the x64 app runs only under Rosetta, and macOS 27 warns on
launch that macOS 28 will not open it. The x64 build is for Intel Macs, which
stop at macOS 27.

## App icons

The artwork is SVG in `assets/icon/`, and every other icon file is derived from
it by one script:

```bash
node scripts/icons/generate.mjs
```

| source | what it is |
|---|---|
| `icon-light.svg`, `icon-dark.svg` | the macOS grid: an 824 squircle in 1024, the τ at its optical centre |
| `square-light.svg`, `square-dark.svg` | full bleed; iOS and the Android launcher cut their own shape |
| `android-foreground.svg` | the τ inside the adaptive icon's 66 dp safe circle |
| `mark-light.svg`, `mark-dark.svg` | the 32-unit mark: favicon, small Windows sizes, the Tau repo's own project icon (the root `t3.json`) |
| `tau-glyph.svg` | the bare τ in `currentColor` (reload curtain) |

The script writes:

- **Desktop:** `assets/tau-icon.png` (checkout window and dock icon, Linux),
  `assets/icon/tau.ico` (Windows: the mark at 16–32 px, the grid icon at
  48–256), and `assets/icon/Tau.icon`, the Icon Composer document `mac.icon`
  points at. electron-builder compiles it with `actool` into `Assets.car` (the
  light, dark, tinted and clear icons of macOS 26+) and `icon.icns` for older
  systems, so **a Mac build needs Xcode 26 or newer**. Without it, point
  `mac.icon` at `assets/tau-icon.png`: macOS 27 shows that as it is, only without
  the dark and tinted appearances.
- **Android:** vector drawables for the adaptive icon's background, foreground
  and Android 13 monochrome layer; `ic_launcher.png` and `ic_launcher_round.png`
  for launchers before Android 8; `splash.png` for light and night.
- **iOS:** the 1024 app icon for the default, dark and tinted appearances, and
  the launch image for light and dark, all without an alpha channel.
- **Web:** `src/web/public/` (favicon, touch icon, manifest icons,
  `manifest.webmanifest`), which the browser client and the phone app's web
  layer both copy to their root.

It needs `rsvg-convert` (`brew install librsvg`, `apt install librsvg2-bin`) and
nothing from npm. The outputs are committed and CI never runs the script, so the
tool is only needed on the machine that changes the artwork. Edit the SVGs, run
the script, commit both. `scripts/icons/icon-files.test.mjs` fails when a
committed text output (vectors, `Tau.icon`, asset catalogs, manifest) no longer
matches the SVGs.

## How an update reaches a user

`publish:` in `tooling/electron-builder.yml` names the GitHub repository,
`Rasalas/tau` for new builds, and electron-builder writes it into
`resources/app-update.yml` inside the app. The window's updater, the host's,
the AppImage's `.deb` offer, the release notes and the `.deb`'s update helper
all read it from there (`scripts/packaging/public-feed.test.mjs` follows it
through each). From there:

1. An installed Tau asks that repository for a newer release a few seconds
   after it starts and then every hour, on the update track the config holds at
   that moment, and downloads one in the background. It keeps asking while a
   downloaded version waits for a restart, and a newer release replaces the
   one on disk. Tau starts each download itself (`autoDownload` is off):
   electron-updater would otherwise fetch and hand the version already on disk
   to Squirrel.Mac again at every check. A Tau running from a checkout never
   checks (`src/main/app-updates.ts`).
2. When the download finishes the window's process publishes an `app-update`
   event and the workbench offers a toast: *Tau 0.2.0 downloaded, restart to
   install*, with a Restart button. It stays until the user acts; closed, the
   sidebar's foot keeps the restart. A page that loads later asks for it
   (`window-action` `status`). Restart (the toast, the sidebar's foot, Update
   now on Settings → About) never installs a stale version (K161):
   - it asks the feed first (15 s at most; a feed that does not answer leaves
     the version on disk) and, when a newer release is out, downloads it while
     the toast shows *Downloading Tau 0.2.1… 41 %*;
   - it then shows *Installing Tau 0.2.1* in the window for about a second,
     and a system notification that outlives the quit says Tau reopens by
     itself and that this can take a few minutes;
   - the quit stops the host as well, with less time than a normal quit, even
     when the host would stay (Settings → Defaults) or a service runs it. A
     service host is asked to stop and never signalled, so launchd or systemd
     leave the unit stopped; the updated window starts it again from the new
     app. A host left running would run on from a bundle ShipIt moves away.
3. A user who ignores the toast gets the update the next time they quit Tau,
   except with the `.deb`, whose update waits for the Restart (below).
4. "Check for Updates…" in the application menu (and Check now on Settings →
   About) asks on demand and reports what it found.
5. The first start of the new version shows its release notes once: a toast,
   *Tau 0.3.0 is installed*, whose What's new opens the list; it goes after
   eight seconds unread or at the next click elsewhere
   (`src/main/release-notes.ts`, state in `<userData>/release-notes.json`). The
   notes are the ones the download brought, else the release of that
   version in `Rasalas/tau-releases`, read through the public API (the moving `nightly` tag for a
   nightly). A dev instance reads `TAU_RELEASE_NOTES_FILE` instead and fetches
   nothing; set `lastVersion` in that file to an older version to see them.

electron-updater reads the `latest-mac.yml`, `latest-linux.yml` and
`latest.yml` files the release carries. `latest-linux.yml` lists the AppImage
and the `.deb`; which one a Linux Tau takes is decided in `linuxInstall`
(`src/main/app-updates.ts`): `APPIMAGE` in the environment means the AppImage,
`/opt/Tau/tau` with `resources/package-type` = `deb` means the package.
`DebUpdater` downloads it; Tau installs it through its root update helper
(`src/main/update-installers.ts`, `bin/tau-update-helper.mjs`). One `pkexec`
call sends the verified file on stdin, and the helper checks it again and
runs `apt-get install -y` on its private copy before Tau restarts. The cache
path never enters a shell command. The two elevated commands in
electron-updater 6.8.9's own `.deb` installer (`dpkg -i`, then
`apt-get install -f` on failure) and its `installerPath` escaping are bypassed.
electron-builder writes `package-type` into
the folder both Linux targets are packed from, so an AppImage may carry it
too; Tau does not trust it alone. Anything else is a copy unpacked by hand,
which cannot replace itself and says so. The `.deb` installs on Restart only
(`installOnQuit: false`), so the password dialog never surprises a quit; with
no polkit agent (no desktop session) pkexec fails and the update waits. The
helper's exit 126 means the password dialog was closed; Tau keeps the
download for another Restart. Exit 127 reports an authorization failure.
The release workflow's Linux job checks the package after building it (Xvfb in
`Recommends`, the AppArmor profile and `bin/tau` inside, the feed naming it).

After changing the updater, verify an installed Debian/Ubuntu copy with the
next nightly: close the password dialog, retry Restart, and confirm the new
version and loaded AppArmor profile. On Windows, verify Restart installs the
downloaded NSIS package and reopens the app. Unit tests check cancellation,
paths containing shell characters, signed downloads and redirect credentials;
they do not replace these installed-app checks.

Dependency security fixes are configured for every current ecosystem in
`.github/dependabot.yml`, including the root, mobile and relay manifests.
Only Pi SDK version updates remain enabled, in a separate block with an
explicit `target-branch: main`; GitHub applies that block to version updates
only. Security blocks have no allowlist and use `open-pull-requests-limit: 0`
to disable version updates. See the
[Dependabot configuration reference](https://docs.github.com/en/code-security/reference/supply-chain-security/dependabot-options-reference#target-branch).
After merging, enable **Dependabot security updates** in the repository's
Settings → Code security. This setting cannot be enabled by the YAML file.

The remaining production advisory is
[GHSA-86w9-cpqp-85rv](https://github.com/advisories/GHSA-86w9-cpqp-85rv) in `node-forge`,
used by the sandbox runtime to create certificates. No patched version is
published as of 2026-10-14. `npm audit` suggests rolling the runtime back to
0.0.50, which predates this dependency; that is not a patched runtime.
Check that advisory and the runtime's dependency
on the next dependency review; update the runtime when it takes a fixed
version. Development dependency upgrades are tracked separately in ticket 82.

An AppImage that runs without Chromium's sandbox offers the `.deb` instead
(`src/main/appimage-install.ts`, before the host and the window start): when
`APPIMAGE` is set, `--no-sandbox` is on the command line (electron-builder's
`AppRun` adds it when `unshare -Ur true` fails), `unshare -Ur true` fails for
Tau too, and `dpkg` and `apt-get` exist. It reads `latest-linux.yml` of its own
release (`releases/download/v<version>/`, or `nightly/`), downloads the `.deb`
into `<userData>/package-install/` and keeps it only when size and SHA-512
match. One `pkexec` call copies it where the user cannot change it, checks the
SHA-512 again as root and runs `apt-get install -y` on it, which brings the
`Depends` and `Recommends`. Tau then exits, and a detached shell starts
`/opt/Tau/tau` once the old process is gone, with AppRun's variables and
`--no-sandbox` removed; the installed Tau offers to delete the AppImage. A
package already installed at least as new skips the download. "Later" is kept
per version in `<userData>/package-install/state.json`. Where pkexec has no
polkit agent, Tau shows `sudo apt install <the downloaded .deb>`.
`TAU_INSTALL_FEED_URL` points the offer at a local feed for tests.

The `.deb`'s maintainer scripts are electron-builder's templates with two
changes (`packaging/linux/`): `/usr/bin/tau` links to `/opt/Tau/bin/tau`, a
wrapper that runs `tau app`/`tau service` on Tau's binary as Node and starts
the app for anything else, and the AppArmor profile is written wherever
`apparmor_parser` exists (loaded only where AppArmor runs and not in a chroot),
so an image prepared in a container gets it too. An upgrade keeps both in place
instead of removing and re-adding them. A release published without them
installs fine and then never updates, which is why the workflow uploads
`release/latest*.yml` and fails when a matrix job produced no files.

On macOS electron-updater downloads the zip, then serves it to Squirrel.Mac
over a local proxy. Squirrel unzips it, verifies the signature and writes
`~/Library/Caches/de.tbuck.tau.ShipIt/ShipItState.plist`, whose
`updateBundleURL` names the bundle ShipIt installs. Each staged download
rewrites that file, and ShipIt reads it again once the app has quit, so the
newest one wins. Squirrel's staging takes a while for a large bundle, and
electron-updater's own `quitAndInstall` does not wait for it after a second
download. Tau counts a version as ready only after Electron's own `autoUpdater`
reported it staged (`nextStaging`), and Restart waits for that.

After the app quits, ShipIt verifies the new bundle's signature, moves the old
bundle away and the new one into place, and relaunches it. Verification reads
every file of the bundle, so its time grows with the bundle's size and file
count; on a busy Mac 0.7.25 (791 MB, 33,000 files) took more than five
minutes. Keep what ships small (below).

Both macOS architectures build on one runner on purpose: each would otherwise
write its own `latest-mac.yml` and the second job to finish would leave the
other architecture without a feed.

### A host without a window

The steps above are the window's. A machine that runs only its host (a
server with `tau-host.service`) updates through the host process itself
(`src/main/host-updater.ts`): it reads the same `latest*.yml`, downloads and
verifies the file its install takes, and installs it when no turn runs; the
`.deb` does so through a root helper that polkit allows without a password.
Settings → About and Settings → Machines show each machine's version and
offer Update now; `tau update` and `tau machines update` do the same from a
terminal. [host-updates.md](host-updates.md) describes it, the helper, the
threat model and the release signature (`latest*.yml.sig`, Ed25519) that
both require. The Linux job's check of the `.deb` looks for the helper, the
script it runs and the three polkit files, and checks that `postinst`
installs the polkit action.

A Tau built before the move to `Rasalas/tau-releases` (0.7.13 and older)
still names `Rasalas/tau`. While that repository was private its checks failed
with a 404 (visible in `<userData>/logs/host.log` as `update.failed`, and in
the host's `host-process.log` as `host-update.check.failed`). Since the source
went public, `Rasalas/tau` answers again and carries each release from 0.7.14
on with its feeds, so such an install finds the next release there; a Mac app that was not
signed still has to be replaced by hand once, because Squirrel.Mac installs
only an update signed like the running app.

## Where releases are published

New builds read releases from the public source repository `Rasalas/tau`.
`publish:` in `tooling/electron-builder.yml` writes that name into every app.
The managed-host bootstrap and release-note fallback use it too.

`Rasalas/tau-releases` was created while the source was private. Older builds
still have that repository embedded, so every stable release and nightly is
published in both repositories during the migration. Both stable releases now
carry the fixed installer names. Source releases are uploaded as drafts and
published only after every required asset arrived, just like the bridge.

Website links, `install:mac`, package-manager metadata and the download report
still use `tau-releases` in this first phase. They move in the follow-up after
the transition release has been available for at least seven days. See
[the migration checklist](release-repository-migration.md). The week starts
when that stable version is published in both repositories, not when this
change is merged. A nightly alone does not migrate Stable installations.

| | `Rasalas/tau` | `Rasalas/tau-releases` |
|---|---|---|
| what | tag on the built commit, generated notes, every file and stable fixed names | the same files and notes; the tag sits on its README-only default branch |
| who reads it | new installed apps and source readers | older installed apps, current download links and package managers |
| written with | the workflow's `GITHUB_TOKEN` | the GitHub App *Tau Releases (Rasalas)*, scoped to this repository with `contents: write` |

Files in both: the installers (`.dmg`, `.zip`, `.AppImage`, `.deb`, `.exe`),
the Android APK (`Tau-<version>.apk`), their `.blockmap` files, `latest-mac.yml`, `latest.yml`, `latest-linux.yml`,
their `.sig` files, and `LICENSE`, which the AUR package installs. Releases
before 0.7.14 exist only in `Rasalas/tau-private`, the repository the source
lived in before it went public; `install:mac --version` falls back to `gh`
there for them.

The `release` job in `.github/workflows/release.yml`:

1. downloads the build artifacts and `tau-feeds` (the merged feeds with their
   signatures), and adds `LICENSE`;
2. checks every feed's signature (`release-signing.mjs check`) and that the
   folder is complete: every feed with its `.sig`, every file a feed names, a
   blockmap for each `.dmg`, `.zip` and `.exe`, and `LICENSE`
   (`scripts/packaging/publish-release.mjs check`);
3. copies the installers to their fixed names and checks with `--stable`,
   then uploads a draft in `Rasalas/tau` with generated notes and publishes it
   only once every file is uploaded;
4. reads that release's notes back, since GitHub would write them for
   `tau-releases` from a history it does not have;
5. keeps the same complete folder, including the fixed names, for the bridge;
6. asks `actions/create-github-app-token` (pinned to a commit) for a token
   limited to `Rasalas/tau-releases` and `contents: write`, from the secrets
   `TAU_RELEASES_APP_ID` (the app's ID) and `TAU_RELEASES_APP_KEY` (its private
   key, PEM);
7. uploads everything to a **draft** release under the same tag in
   `Rasalas/tau-releases`, with those notes;
8. publishes the draft as the latest release only when every file is uploaded
   (`publishDraft`). Until then, installed apps keep seeing the previous
   release instead of a feed that names files not yet there.

A failed run can be re-run. The action reuses the release of the tag in
either repository, keeps a published one published, and replaces files of the
same name.

### Fixed download names

The website and the README link the newest stable installer as
`https://github.com/Rasalas/tau-releases/releases/latest/download/<name>`,
which needs a name without a version. Every stable release in
Both repositories carry a copy of each stable installer under one:

| File in the release | Fixed name |
|---|---|
| `Tau-<version>-arm64.dmg` | `Tau-mac-arm64.dmg` |
| `Tau-<version>.dmg` | `Tau-mac-x64.dmg` |
| `Tau-Setup-<version>.exe` | `Tau-windows-x64.exe` |
| `Tau_<version>_amd64.deb` | `Tau-linux-amd64.deb` |
| `Tau-<version>.AppImage` | `Tau-linux-x86_64.AppImage` |
| `Tau-<version>.apk` | `Tau-android.apk` |

`STABLE_NAMES` in `scripts/packaging/publish-release.mjs` is the list.
`check --stable` fails when a copy or the versioned file behind it is missing
(a stable release without its APK, say), or a copy's size differs from its
source, and a plain `check` fails when a nightly carries one. The feeds keep
the versioned names, so updates and the package managers are unaffected. A
nightly has none: `latest/download` never points at a prerelease.

The `nightly` job does the same under the tag `nightly` (below), with the
previous nightly removed from each repository first. The `preflight` job fails a
publishing run before it builds when the app's secrets are missing.

The GitHub App's key can upload to `Rasalas/tau-releases`, but it cannot
make an installed Tau accept an update, because hosts and the Linux helper
require the release signature ([host-updates.md](host-updates.md#release-signing)).
Rotate it in the app's settings (Generate a private key, replace the secret,
delete the old key).

### Stable and nightly

Settings → About → **Pre-release builds** writes `updates.channel` (`stable` or
`nightly`) to this machine's `~/.tau/config.json`; the row is hidden while the
window is a client of a host on another machine, because the updater reads the
file of the machine it runs on. `src/main/app-updates.ts` reads the channel
before every check, and again when the host reports a config change, so a
switch checks at once.

| | Stable | Nightly |
|---|---|---|
| feed | the GitHub provider from `app-update.yml`: the latest release, never a prerelease | `https://github.com/Rasalas/tau/releases/download/nightly/latest*.yml` in new builds, read as a generic feed |
| `allowPrerelease` | off | on |
| `allowDowngrade` | on only when the running build is a nightly | off |

Nightly uses a plain URL because the GitHub provider cannot follow one moving
tag: it looks for a semver tag per build. Switching from nightly back to stable
installs the latest stable release even though it is older. With no channel in
the config, a build follows its own kind: a nightly installed by hand stays on
nightly instead of downgrading itself on the first check.

### Version skew

The window process and the host process it talks to say hello with their Tau
version. When the two differ, the workbench shows a *Version mismatch* line
above the status line, where a lost connection shows too, with both versions
and a Dismiss button. A supervised host of another version is replaced when the
window starts (ADR 0021), so in practice this shows for a window attached to a
host on another machine (`TAU_HOST_URL`) that runs a different build.

### A build replaced under an open page

The renderer loads most surfaces as hashed chunks. A browser tab keeps the
build its host served, and a window keeps the build it started with, so after
a host update or a rebuild the next chunk it asks for may be gone. The first
missing chunk reloads the page once; a marker per build in `sessionStorage`
stops a second reload of the same build. If the chunk is still missing, the
feature shows *Tau was updated. Reload to continue.* in its own place, with
*Reload window* and the failed URL under Details. A browser tab also watches
the host's version in its hello: when it changes after the page loaded, the
status line offers *Reload*.

### The move to `de.tbuck.tau`

The desktop app was `dev.tbuck.tau`, its bundle id on macOS and its
AppUserModelID on Windows. The phone app was `io.github.rasalas.tau`. Both are
`de.tbuck.tau` now, and the first release with the new id breaks the update
chain in these places:

- **macOS: install once by hand.** Squirrel.Mac installs an update only if its
  signature satisfies the running app's designated requirement, and that names
  the bundle id. A Tau with the old id downloads the release and cannot install
  it. Use `npm run install:mac`, the `.dmg`, or `brew reinstall --cask tau`;
  `brew upgrade` skips a cask that updates itself. After that:
  - macOS asks again for Screen Recording and Accessibility, which computer
    use and snapshots need, and for Notifications and Local Network. The
    entries for `dev.tbuck.tau` stay in System Settings until you remove them.
  - The saved machines' tokens live in the keychain item "Tau Safe Storage";
    a signed build asks once whether the new Tau may read it. Answer Always Allow.
  - The background service keeps its label `dev.tbuck.tau.host`, so no second
    agent runs beside it. Its LaunchAgent names the old bundle id, so
    Settings → Connections → Background says *Needs repair*. Repair, or
    `tau service install`, rewrites it in place.
  - userData `tau-pi-desktop-prototype`, `~/.tau` and `~/.pi` do not move.
    Caches and preferences under the old id stay behind; the cask's `zap`
    removes both.
- **Windows: updates itself.** `nsis.guid` stays the GUID electron-builder
  derived from `dev.tbuck.tau`, so the installer sees the same install and
  replaces it. Windows shows a toast only when the shortcut's AppUserModelID
  matches the app's, so `packaging/windows/installer.nsh` stamps the new one on
  the shortcuts an update keeps. If toasts stay silent after the update, running
  the new setup once by hand recreates the shortcuts.
- **Linux: nothing changes.** The `.deb` is still `tau`, and the desktop
  entry's name and `StartupWMClass` come from the product and executable names,
  not from the app id.
- **Phones: a new app.** iOS and Android install `de.tbuck.tau` beside the old
  app; pair it again, allow notifications again, then delete the old one. It
  needs a new App ID with Push Notifications, a profile, an App Store Connect
  record, and a Firebase Android app for the new package name with its
  `google-services.json`, see [mobile-testflight.md](mobile-testflight.md). The
  APNs key belongs to the team and stays.

For the release notes:

> Tau's app id is now `de.tbuck.tau`. On macOS this version does not arrive as
> an update. Install it once by hand with `brew reinstall --cask tau` or the
> `.dmg`, allow Screen Recording, Accessibility and Notifications again, and
> repair the background service under Settings → Connections if it asks.
> Windows and Linux update as usual. The phone app is a new app under the same
> name: install it, pair it again, and delete the old one.

## Nightly builds

The Nightly update track checks both the nightly and stable feeds and offers
the higher version. For example, `0.7.40` updates
`0.7.40-nightly.20261008.50`, while `0.7.41-nightly.20261009.51` is newer than
`0.7.40`. Installing a stable release keeps the Nightly track selected. A
manually installed nightly with no saved track saves that preference before
taking a stable update. Stable continues to check only stable releases.
If one feed is unavailable or its signature is invalid, Nightly uses the
other trusted feed and keeps any newer update already downloaded.

`.github/workflows/release.yml` has a schedule (03:14 UTC). Its `gate` job
decides whether anything runs:

- only on `Rasalas/tau` (a fork's schedule stops there);
- only once the repository variable `NIGHTLY` is `true`;
- only when `main` moved since the commit the tag `nightly` points at by
  something the app ships (`.github/scripts/nightly-changes.mjs`). A release's
  version bump, `docs/`, Markdown, tests and `.github/` alone would build the
  same app again as the next patch's nightly. `npm run release:nightly` builds
  either way.

A run that passes builds the desktop apps and signed phone apps. The phones go to
TestFlight and Google Play's `internal` testing track, never the public stores.
The desktop jobs replace `package.json`'s version with
`<next patch>-nightly.<UTC date>.<run number>` (for 0.4.0:
`0.4.1-nightly.20260922.42`, from `scripts/packaging/nightly-version.mjs`). The
`nightly` job asks GitHub for the merged changes since the previous `nightly`
tag, then deletes the previous release (only if it is a prerelease) and the tag.
It publishes the new build and those notes as a prerelease under the same tag,
never marked latest. It does so in `Rasalas/tau`, whose tag the `gate` compares
with `main`, and in `Rasalas/tau-releases` for older installed apps. In both
repositories the new nightly is a draft until every file is uploaded. In
`tau-releases` its tag sits on the default branch because the built commit
is not in that repository. The stable
`release` job never runs for a nightly. The moving tag is published only after
both mobile upload jobs succeed, so a failed upload does not suppress the next
scheduled attempt.

Switch the schedule on (repository admin, once):

```bash
gh variable set NIGHTLY --repo Rasalas/tau --body true
```

or Settings → Secrets and variables → Actions → Variables → New repository
variable, `NIGHTLY` = `true`. Delete the variable to stop the schedule. Publish
one right away, even without new commits:

```bash
npm run release:nightly
```

The command requires the GitHub CLI (`gh`) authenticated with permission to run
Actions in `Rasalas/tau`. It dispatches `release.yml` with `nightly=true` on the
remote `main`, even if run from a different local branch. It builds and publishes
the desktop apps and portable hosts, uploads iOS to TestFlight and Android to
Google Play's `internal` testing track. It does not build locally or change the
checkout's version. Dispatch succeeds before the release finishes; follow the
run in GitHub Actions to check the build and uploads.

Preview the dispatch without starting a release:

```bash
npm run release:nightly -- --dry-run
```

The underlying command is:

```bash
gh workflow run release.yml --repo Rasalas/tau --ref main -f nightly=true
```

Before switching it on, know what it costs and needs:

- Each nightly builds the desktop/portable hosts plus Android and iOS on
  GitHub-hosted runners. Days without commits cost one short gate job.
- Mobile signing, Firebase and App Store Connect credentials are required;
  `PLAY_SERVICE_ACCOUNT_JSON` is also required for a nightly. Missing credentials
  fail preflight rather than silently omitting an update.
- It needs the publishing app's secrets like a release
  ([Where releases are published](#where-releases-are-published)).
- A nightly is signed like a release and fails without
  `TAU_RELEASE_SIGNING_KEY` ([Update feeds](#update-feeds)).
- The tag `nightly` must stay movable in both repositories: do not enable
  *immutable releases* for either, and do not put `nightly` under a tag
  ruleset or protection that forbids deleting it.

## Phone apps

Stable releases and nightlies build the app in `mobile/` for both phones.
Nightlies upload only to TestFlight and Play's internal testing track. Ordinary
non-publishing dispatches archive/build without uploading. TestFlight still
needs Apple's processing and configured tester access before a build appears.

| | Android | iOS |
|---|---|---|
| job | `android` (`ubuntu-24.04`, the image's JDK 21) | `ios` (`xcode-27`, Xcode 27.2) |
| starts | with the desktop builds | after `preflight` and `verify` (when that runs) |
| signed with | the upload key (`ANDROID_UPLOAD_KEYSTORE`) | automatic signing through the App Store Connect key |
| goes to | the release (APK) and Play's internal testing (App Bundle, `play` job) | TestFlight |
| version | `package.json`'s | `package.json`'s |
| build number | `versionCode` = 1,000,000,000 + the run number of `release.yml`, for stable and nightly alike | 100 + the run number of `release.yml` |

Both build the web layer as a release (`vite build` without the development
mode) and fail when it holds the automation bridge the simulator scripts use.

### Android

`mobile/android/app/build.gradle` signs the release build with the upload key
when `TAU_ANDROID_KEYSTORE` names a keystore; `TAU_ANDROID_KEYSTORE_PASSWORD`
is the store's password and the key's, `TAU_ANDROID_KEY_ALIAS` the alias
(`upload` by default). Without it the release build stays unsigned. The job
decodes `ANDROID_UPLOAD_KEYSTORE` (base64 of the PKCS12 file) into the
runner's temp folder, runs `./gradlew bundleRelease assembleRelease`, and
deletes it again. It then checks the APK's signature (`apksigner verify`) and
that it says `de.tbuck.tau` with the expected versionCode and versionName.

- **Push.** `ANDROID_GOOGLE_SERVICES_JSON` (base64) becomes
  `google-services.json`: the Firebase project `tau-push-e3c95`, which holds
  the Android app `de.tbuck.tau`. Google's Gradle plugin fails a build whose
  project lacks that app with an error that does not say so, so the job checks
  first. A release without the secret, or with a project lacking the app,
  fails (`preflight`, then `android`); a dry run warns and builds an app that
  cannot take pushes. The app asks Firebase for a token only after the
  user allowed notifications (`firebase_messaging_auto_init_enabled` is off in
  the manifest). The push relay in the same project is not part of a release:
  `push-relay.yml` deploys it on its own ([push.md](push.md)).
- **versionCode.** CI passes `-PtauAndroidVersionCode` from
  `mobile-version.mjs android-build --run <n>` and checks the APK against that
  same number. Both channels use 1,000,000,000 + the release workflow run number,
  above the previous version-derived codes. Successive builds of unchanged
  `package.json` and stable builds after a nightly therefore remain upgradable.
  Play accepts a code once; a rerun of the same workflow run skips an existing
  bundle. A new dispatch gets a new code. Numbers above Play's 2,100,000,000
  limit are rejected. Local builds retain the old version/revision default;
  they cannot update CI-numbered installs. Use the release workflow for Play.
- **The APK** goes into the release as `Tau-<version>.apk` and, in
  `tau-releases`, also as `Tau-android.apk`, for sideloading
  (`releases/latest/download/Tau-android.apk`). No feed names it; a sideloaded
  app does not update itself.
- **Play.** For stable releases, `play` waits for `release` to publish. For
  nightlies, it waits for the Android build and verification, without needing
  a stable release. It uploads the App Bundle to the `internal` track with `scripts/packaging/play-upload.mjs`,
  which talks to the Google Play Developer API directly: a service account's
  JSON key in `PLAY_SERVICE_ACCOUNT_JSON`, a token for the
  `androidpublisher` scope, then one edit that uploads the bundle, sets it on
  the track and commits. The secret is set in `release` (a service account
  invited in the Play Console with release rights for the testing tracks). Without it the job says so
  and succeeds; the bundle stays in the run's `play-bundle` artifact for a day. While Play still
  treats the app as a draft (before its first release was rolled out in the
  Play Console), it takes only draft releases; the script then makes one, and
  it has to be rolled out by hand. What the Play Console needs before that:
  a developer account, the app `de.tbuck.tau`, the service account invited
  with release rights for the testing tracks.

A signed build on this Mac, for initial bootstrapping before CI-numbered
uploads (the password is read, not typed on the command line). After CI uploads,
use the workflow rather than these legacy local version codes:

```bash
cd mobile && npx vite build && npx cap sync android && cd android
export TAU_ANDROID_KEYSTORE=/path/to/android-upload-key.jks TAU_ANDROID_KEY_ALIAS=upload
read -rs TAU_ANDROID_KEYSTORE_PASSWORD && export TAU_ANDROID_KEYSTORE_PASSWORD
./gradlew --no-daemon bundleRelease assembleRelease
# app/build/outputs/bundle/release/app-release.aab, app/build/outputs/apk/release/app-release.apk
```

### iOS

The iOS job selects Xcode 27.2 through `DEVELOPER_DIR` on GitHub's
[`xcode-27` runner](https://github.com/actions/runner-images/blob/main/images/macos/xcode-27-arm64-Readme.md).
It checks the device SDK before building. [Apple requires the iOS 27 SDK
or later](https://developer.apple.com/app-store/submitting/) for uploads
starting in April 2027. The app and its widgets keep iOS 17 as their deployment target.

`ios` archives the app with the App Store Connect key that also notarizes the
Mac apps (`APPLE_API_KEY_P8`, `APPLE_API_KEY_ID`, `APPLE_API_ISSUER`), for team
`V4MWQ28RZ2`:

```bash
xcodebuild archive -project mobile/ios/App/App.xcodeproj -scheme App -configuration Release \
  -destination generic/platform=iOS -archivePath Tau.xcarchive \
  MARKETING_VERSION=<version> CURRENT_PROJECT_VERSION=<build> DEVELOPMENT_TEAM=V4MWQ28RZ2 \
  -allowProvisioningUpdates -authenticationKeyPath AuthKey_<id>.p8 \
  -authenticationKeyID <id> -authenticationKeyIssuerID <issuer>
xcodebuild -exportArchive -archivePath Tau.xcarchive -exportOptionsPlist export.plist \
  -exportPath export -allowProvisioningUpdates -authenticationKeyPath … # the same key
```

`export.plist` says `method` `app-store-connect`, `destination` `upload`,
`teamID` `V4MWQ28RZ2` and `signingStyle` `automatic`, so the export step is
the upload. Xcode creates or fetches the certificates and profiles through the
key (cloud signing); the key needs a role in App Store Connect that may manage
certificates, which Admin has. The key file lives in the runner's temp folder
for the step and is deleted when it ends.

The job sets `TAU_IOS_WIDGETS` to `1` (since 0.7.31): the TestFlight build
carries the TauWidgets extension and the App Group. Set it to `0` to ship
without them, as up to 0.7.30: `scripts/packaging/ios-widgets.mjs` then
removes the App target's dependency on TauWidgets, its embed and the
`com.apple.security.application-groups` entitlement from the checkout before
the archive; the widget code stays in the repository. The app then neither
writes widget snapshots nor starts Live Activities. `IOS_PROFILE` alone signs
it: an App Store profile for `de.tbuck.tau` with production push and the
shared `de.tbuck.tau.shared` keychain group (the team wildcard covers it);
`IOS_WIDGET_PROFILE` is ignored.

With `TAU_IOS_WIDGETS: "1"`, supply both `IOS_PROFILE` and
`IOS_WIDGET_PROFILE`. They are separate App Store distribution profiles for
`de.tbuck.tau` and `de.tbuck.tau.widgets`, both on team `V4MWQ28RZ2`, with
App Group `group.de.tbuck.tau` and the shared keychain group.
`node scripts/packaging/ios-store-profiles.mjs` registers the widget's App ID,
turns on App Groups for both and creates the two profiles through the App
Store Connect API; the group itself is assigned to the App IDs by hand in the
developer portal, which the API cannot do. The workflow checks every profile
before installing any, rejects expired or development profiles, selects the
profile for each target through `profiles.xcconfig`, and names each bundle
identifier when exporting. With no profile set, automatic signing remains
available. A dry run without the Apple key archives unsigned.

- **When it uploads:** for a `v*` tag or a `publish` dispatch. A dispatch on
  `main` archives signed and uploads nothing; a branch's dry run, which has no
  key, archives unsigned. The release job does not wait for `ios`: TestFlight
  gets the build even if a desktop platform fails, and a failed upload leaves
  the release alone.
- **Build number:** `CFBundleVersion` is 100 plus the run number of
  `release.yml` (`scripts/packaging/mobile-version.mjs ios-build`). The builds
  up to 0.7.14 were numbered 1 to 9 by hand, so the automatic ones start above
  them, and every run counts up, dry runs and nightlies included. Gaps are
  normal. A re-run of the same run keeps its number, and App Store Connect
  refuses a number it has seen for that version: dispatch a new run instead of
  re-running `ios`.

## Package managers

`packaging/` holds a Homebrew cask, the winget manifest triple and the AUR
package `tau-bin`, all written by one command from a published release:

```bash
npm run packaging:update -- --tag v0.4.1
git add packaging && git commit -m "chore(packaging): v0.4.1"
```

It reads the release from `Rasalas/tau-releases` through GitHub's public API
(no login), takes each installer's SHA-256 from GitHub's asset `digest`, and
writes `packaging/homebrew/tau.rb`, `packaging/winget/Rasalas.Tau*.yaml`,
`packaging/aur/tau-bin/PKGBUILD` and `.SRCINFO`, plus
`packaging/release.json`, the release they were written from.
`scripts/packaging/packaging.test.mjs` renders that file again and fails when
the committed files disagree with it, so edit the scripts, never the output.
`--release-json <file>` works without network. Nightlies are not packaged.

All three download the assets anonymously, and winget's validation rejects
a URL it cannot fetch, so the installers, the homepage and `LICENSE` all
point at the release in `Rasalas/tau-releases`. Only winget's `PublisherSupportUrl` names `Rasalas/tau/issues`,
which answers once the source repository is public. `packaging/release.json`
records the published release the committed files describe.

### Homebrew (macOS)

Homebrew only installs casks from a tap, a GitHub repository named
`homebrew-<name>`. Once:

1. Create the public repository `Rasalas/homebrew-tau` (empty, default branch
   `main`).
2. Clone it, copy the cask in and push:

   ```bash
   git clone git@github.com:Rasalas/homebrew-tau.git
   mkdir -p homebrew-tau/Casks
   cp packaging/homebrew/tau.rb homebrew-tau/Casks/tau.rb
   cd homebrew-tau && git add Casks/tau.rb && git commit -m "tau 0.4.0" && git push
   ```

3. Check it on a Mac: `brew install --cask rasalas/tau/tau`, then
   `brew uninstall --cask tau`.

After each release: `npm run packaging:update`, copy `packaging/homebrew/tau.rb`
to the tap's `Casks/tau.rb`, commit, push. Users install with:

```bash
brew install --cask rasalas/tau/tau
```

The cask sets `auto_updates true`: Tau updates itself, and `brew upgrade`
leaves it alone unless run with `--greedy`. Until the build is signed
([Signing](#signing)), macOS may refuse the first launch; the cask's caveats
say how to allow it. `brew uninstall --zap` also removes `~/.tau` and the app's
Library folders. Automating the tap update from the release workflow would need
a token with write access to the tap as a secret; that is not wired up.

### winget (Windows)

winget installs from `microsoft/winget-pkgs`, one pull request per version.

1. Fork `microsoft/winget-pkgs` on GitHub.
2. In the fork, add the three files under
   `manifests/r/Rasalas/Tau/<version>/`:

   ```bash
   mkdir -p manifests/r/Rasalas/Tau/0.4.0
   cp <tau>/packaging/winget/Rasalas.Tau*.yaml manifests/r/Rasalas/Tau/0.4.0/
   ```

3. On a Windows machine, check them: `winget validate --manifest
   manifests\r\Rasalas\Tau\0.4.0` and `winget install --manifest
   manifests\r\Rasalas\Tau\0.4.0` (the second installs Tau).
4. Open a pull request to `microsoft/winget-pkgs` titled `New package:
   Rasalas.Tau version 0.4.0`, and answer the bot's checks. The first
   submission of an unsigned installer may be held for manual review;
   SmartScreen reputation is part of it.

Later versions: the same with the new version folder (title `New version:
Rasalas.Tau version 0.4.1`), or `wingetcreate update Rasalas.Tau --version
0.4.1 --urls <installer URL> --submit` with a GitHub token, which writes the
same manifests itself. Users install with `winget install Rasalas.Tau`.

Releases up to 0.4.0 name the installer `Tau.Setup.<version>.exe`; from the next
one it is `Tau-Setup-<version>.exe`, the name `latest.yml` always used, so
Windows installs finally find their updates (`nsis.artifactName` in
`tooling/electron-builder.yml`).

### AUR (Arch Linux)

`tau-bin` repacks the release's `Tau-<version>.AppImage` into `/opt/tau-bin`,
with `/usr/bin/tau`, a desktop entry and the icons. Once:

1. Create an account on <https://aur.archlinux.org> and add an SSH public key
   to it (My Account → SSH Public Key).
2. Set the contact line you want published at the top of
   `packaging/aur/tau-bin/PKGBUILD` (`# Maintainer: …`, in
   `scripts/packaging/update-aur.mjs`).
3. On Arch Linux (a VM or container will do), build and check the package
   before the first push:

   ```bash
   cp -r packaging/aur/tau-bin /tmp/tau-bin && cd /tmp/tau-bin
   makepkg --printsrcinfo | diff - .SRCINFO   # must print nothing
   namcap PKGBUILD
   makepkg -si                                # installs it on that machine
   ```

4. Push to the AUR, which creates the package on the first push:

   ```bash
   git clone ssh://aur@aur.archlinux.org/tau-bin.git
   cp /tmp/tau-bin/PKGBUILD /tmp/tau-bin/.SRCINFO tau-bin/
   cd tau-bin && git add PKGBUILD .SRCINFO && git commit -m "tau-bin 0.4.0-1" && git push
   ```

After each release: `npm run packaging:update`, then steps 3 and 4 with the
new files. Users install with an AUR helper, e.g. `yay -S tau-bin`. The package
conflicts with `tau-editor`, which also installs `/usr/bin/tau`.

## Signing

Unsigned builds are the default and work everywhere, with the usual first-run
warning: on macOS the app has to be opened from the context menu once, and
Windows SmartScreen asks for a confirmation.

One thing an unsigned macOS build cannot do is show a notification. Since
Electron 42 notifications go through Apple's `UNNotification` API, which
refuses an ad-hoc signed app (`UNErrorDomain` error 1), so `notify` answers
`"unavailable"` there, and so does a checkout running `node_modules/electron`.
The badge on the icon is not affected. A local `npm run dist:mac` signs with
whatever Apple Development identity the keychain holds, and that build shows
notifications.

Releases from 0.7.14 on sign the Mac apps with a Developer ID and have Apple
notarize them. electron-builder turns both on by itself once the credentials
are in the environment, so there is nothing to switch on in the
configuration. The secrets live in the environment `release`:

| Secret | What it is |
|---|---|
| `CSC_LINK` | base64 of the Developer ID Application `.p12` (a hosted runner has no file to point at) |
| `CSC_KEY_PASSWORD` | its password |
| `APPLE_API_KEY_P8` | an App Store Connect API key (`.p8`) that notarizes; the workflow writes it to a file for electron-builder |
| `APPLE_API_KEY_ID` | that key's id |
| `APPLE_API_ISSUER` | its issuer id |
| `IOS_DIST_P12` | base64 of the Apple Distribution `.p12` the iOS job imports into a temporary keychain; without it Xcode would need Apple's cloud signing and an Admin key |
| `IOS_DIST_P12_PASSWORD` | its password |
| `IOS_PROFILE` | base64 App Store profile for `de.tbuck.tau`; with `TAU_IOS_WIDGETS` 1 it needs the App Group and the widget profile too |
| `IOS_WIDGET_PROFILE` | base64 App Store profile for `de.tbuck.tau.widgets`, with the same App Group and shared keychain entitlement; read only with `TAU_IOS_WIDGETS` 1 |

Only the macOS build reads them: it is the only build job in the environment,
and the Package step passes them only when the matrix entry is macOS, since
the Windows job would otherwise take the Developer ID certificate for
Authenticode. The step unsets whichever of these is empty: electron-builder
treats an empty value as "set" and would fail looking for a certificate that
is not there. Without `CSC_LINK` it also sets
`CSC_IDENTITY_AUTO_DISCOVERY=false`, so a runner never picks up a stray
keychain identity. A branch's dry run has no secrets and builds unsigned
([Build all platforms without publishing](#build-all-platforms-without-publishing)).

macOS builds ask for the hardened runtime, which needs the entitlements in
`assets/entitlements.mac.plist`: V8 compiles at runtime, and Tau loads
extension code it compiled itself.

Windows signing is not wired up, so SmartScreen may warn on the first launch
of the installer. Adding it means a `win.signtoolOptions` (or Azure Trusted
Signing) block, its secrets in `release`, and the same unset-if-empty
treatment.

### Update feeds

Separate from code signing, and not optional: every `latest*.yml` a release
publishes carries a `latest*.yml.sig`, and a host or the Linux update helper
refuses a feed without one ([host-updates.md](host-updates.md#release-signing)).

| Secret | What it is |
|---|---|
| `TAU_RELEASE_SIGNING_KEY` | the Ed25519 private key (PKCS#8 PEM) whose public key is in `src/shared/release-keys.ts` and `bin/tau-update-helper.mjs`; during a rotation, two PEM blocks |

Only the `sign` job reads it (and `preflight` checks that it is set). The job fails when the secret signs with a key
the commit does not list, so a wrong secret cannot publish feeds that every
host would refuse. How to rotate the key: [host-updates.md](host-updates.md#rotating-the-key).

## Runners and environments

Every workflow runs on GitHub-hosted runners pinned to an image. The Mac
desktop builds use `macos-26` with Xcode 26.6 for Icon Composer. The iOS
job uses `xcode-27` with Xcode 27.2 for TestFlight. Actions are pinned
to a full commit SHA with the version in a comment; the repository requires
that. No workflow uses `pull_request_target` or `workflow_run`, and every
checkout except the release gate's drops its credentials, so a pull request
from a fork runs with a read-only token and no secret.

| Workflow | Runs on | Jobs |
|---|---|---|
| `ci.yml` | pull requests, pushes to `main` | `checks` (lint, typecheck, build), `test (1/3)` to `test (3/3)` (the suite in three shards), `smoke` |
| `performance.yml` | pull requests, pushes to `main` | build, Git, host, session storage and paging budgets block; renderer and start structural checks block, their timings remain advisory ([PERFORMANCE.md](PERFORMANCE.md)) |
| `release.yml` | `v*.*.*` tags, the nightly schedule, dispatch | above |
| `pages.yml` | pushes to `main` that touch `site/`, `docs/` and the rest the website builds from | builds the site without write access, then deploys it to GitHub Pages |
| `windows.yml` | dispatch only | the Windows checks ([windows.md](windows.md)) |
| `cleanup-artifacts.yml` | daily | deletes artifacts older than two days |

`release.yml`'s secrets live in two environments, not in the repository:

- **`release`** holds `TAU_RELEASE_SIGNING_KEY`, `TAU_RELEASES_APP_ID`,
  `TAU_RELEASES_APP_KEY`, `CSC_LINK`, `CSC_KEY_PASSWORD`, `APPLE_API_KEY_P8`,
  `APPLE_API_KEY_ID`, `APPLE_API_ISSUER`, the phone apps' `ANDROID_UPLOAD_KEYSTORE`,
  `ANDROID_UPLOAD_KEYSTORE_PASSWORD`, `ANDROID_UPLOAD_KEY_ALIAS`,
  `ANDROID_GOOGLE_SERVICES_JSON` and `PLAY_SERVICE_ACCOUNT_JSON`
  ([Phone apps](#phone-apps)). Only `main` and `v*` tags may
  deploy to it. `preflight`, the macOS builds, `android`, `ios`, `sign`,
  `release`, `nightly` and `play` run in it for a tag, a nightly, a `publish`
  dispatch, or any dispatch on `main`.
- **`release-dry-run`** holds nothing. A dispatch on any other branch runs in
  it and builds unsigned.

The gate job decides which one a run gets. The Linux and Windows builds and
`verify` never enter an environment.

The runners used to be self-hosted machines, for the minutes. A public
repository must not have self-hosted runners: a pull request can change a
workflow file and pick any runner label. How the move went is in
[scripts/open-source/cutover.md](../scripts/open-source/cutover.md).

## What ships, and what has to stay outside the archive

`files:` in `tooling/electron-builder.yml` starts from everything and names what to
leave out: sources, scripts, docs, reports, tests, and the parts of Pi and of
computer use that only another platform would use. Source maps stay out too
(about 6,900 files and 80 MB in 0.7.25), as do `dist-source` (the editable
source ships once, as the `tau-source` resource) and the pruned
`node_modules/typescript` (the editable source links
`tau-source-vendor/typescript`). Each of these files would be one more for
ShipIt to verify at every update. Measure a change with
`CSC_IDENTITY_AUTO_DISCOVERY=false npx electron-builder -c tooling/electron-builder.yml --mac --dir --publish never`
and `du -sh release/mac-arm64/Tau.app`.

**The kits ship as their own artifact.** `dist-kits/` is `@tau/kits`, every kit
under `kits/` compiled by `scripts/build-kits.mjs`, with `dist-kits/manifest.json`
naming the set and its version. `npm run build` writes it and the default
`**/*` carries it into the archive; `kits/` is excluded from that runtime
archive, so `dist-kits/` is the only place the installed runtime reads a kit
from. A second copy of the sources and build dependencies ships outside the
archive as the seed for Tau's versioned, user-editable source tree. Its version lives in `kits/package.json`, moves
with the set rather than with the app, and shows in Settings → Diagnostics
and on each bundled extension's page. A release with a stale `dist-kits/` fails loudly: each
manifest's `engines.api` is checked against the running
`EXTENSION_API_VERSION`.

`assets/` is `buildResources` and stays out of the archive by
electron-builder's own default, so an installed app has no `assets/tau-icon.png`.
It wears the icon the installer baked into the bundle instead, and
`src/main/index.ts` reads that path only where it exists.

`asarUnpack:` names what cannot stay inside `app.asar`. Electron reads the
archive through its own patched `fs`, but a process it spawns and a worker
thread it starts open the file themselves and find nothing there:

- **esbuild's native binary** (`@esbuild/*`). The host compiles every extension
  with it, and esbuild spawns the binary as a child process.
  `src/main/packaged-app.ts` also points `ESBUILD_BINARY_PATH` at the unpacked
  copy, because esbuild resolves the path with `require.resolve` and would get
  the archive path back.
- **`dist-electron/main/`**, for the isolated host extension worker
  (`new Worker(...)`) and the headless host, which is started as a script.
- **Pi's image resize worker and its WebAssembly**, another worker thread.
- **Computer use's driver app**, which is launched as a program.
- **Every `*.node`**, the native addons Electron loads with `dlopen`.

electron-builder has to stay at 26.0.14 or newer. Older versions join every
unpacked file's absolute temp path into one glob, and minimatch refuses a
pattern over 64 KiB. That is how the macOS build of 0.5.1 failed with
`pattern is too long`: it had about 500 such paths under the Mac's long
`$TMPDIR`.

A hidden top-level directory needs its exclusion pattern spelled out as
`!name/**`, not just `!name`: electron-builder only auto-adds the recursive
suffix to a bare negated pattern when the pattern has no `.` in it, and a
leading dot always defeats that check, so a bare `!.name` only ever excluded
the directory entry itself, not what's in it.

The one `files:` list above is also the only place platform-conditional
exclusions can go (the computer-use driver binary, via the `${platform}`
macro). A same-shaped `files:` under `mac`/`linux`/`win` looks equivalent but
isn't: it builds a *second*, unmerged copy of this file set rooted at the same
directory, and electron-builder walks the project twice, concurrently, into
the same destination — a race that surfaces as an `EEXIST` on whichever file
loses it, and, more quietly, as every file *neither* copy of `files:`
excludes (everything not covered by the platform-only override) shipping
regardless of what the root list says.

Verified 2026-09-06 on GitHub-hosted runners (`gh workflow run release.yml
--ref feat/p5-release-dispatch -f publish=false`): all three platforms built
clean and their `app.asar` was audited (via `npx asar list`) to confirm none
of the excluded directories or `*.test.js` files leak in, and that each
archive carries only its own platform's computer-use driver binary. The Linux
`.AppImage` was also launched — `--appimage-extract`'s stub won't run under
QEMU's x86-64 emulation on Apple Silicon, so the squashfs payload was
extracted directly instead (offset from the ELF section-header table, per
`readelf -h`) — and its Electron binary came up under `xvfb-run` with a
working CDP endpoint. The Windows `.exe` was opened with `7z` down to its
inner `app-64.7z`; the file list matched the Linux/macOS audits. The macOS
`.zip` got the same `asar` audit; launching it outside Finder is blocked by
Gatekeeper for an unsigned, adhoc-signed build regardless of packaging
correctness (see Signing, above), so that one is content-verified only.

The macOS build was also *run*, 2026-09-06: `release/mac-arm64/Tau.app`'s own
binary started directly (Gatekeeper stops the extracted `.zip`, not the app
electron-builder just wrote), with `TAU_USER_DATA` and
`PI_CODING_AGENT_SESSION_DIR` pointed at a scratch directory and a
`--remote-debugging-port` to drive it. All fifteen kits loaded from inside
`app.asar`, a prompt round-tripped, and safe mode came up with none of them.
That run is what turned up the dock-icon crash: `app.dock.setIcon` pointed at
`assets/tau-icon.png`, a checkout-only path that does not exist inside
`app.asar`, and threw inside the same `whenReady` callback that creates the
window, taking the window down with it. Fixed 2026-09-06 by treating a missing
icon file as no icon instead of an error (`src/main/index.ts`); an audit of
the archive would never have found it.
