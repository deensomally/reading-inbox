# Reader-only updates for Reading Box 1.0

**Use only after approval of both the utility and the specific reader version.** This is a separate tool. Pulling a newer source tree, running a migration or enabling automatic updates is unnecessary for the **+ Prepare** correction.

## Everyday use

Once the approved version is staged, open **Update Reading Box** on the home PC. Leave the service running. Wait for **Updated and verified** or **Already verified and current**. Use the same shortcut independently on the laptop whenever convenient. Either computer can go first.

| Reader                  | Where to update | What to do in the existing browser                                                                                                             |
| ----------------------- | --------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| Home PC                 | Home PC         | Return to the inbox and choose **Update Reading Box** if offered.                                                                              |
| Pixel and laptop Remote | Home PC only    | Reconnect to the same private Tailscale address. Bring the installed app or Remote reader to the foreground. Accept the update from the inbox. |
| Laptop Local            | Laptop only     | Open the existing Local reader and accept the update if offered.                                                                               |

New files are available to connected readers as soon as the host switches. Browser activation happens separately. Open articles stay open. The visible reader checks on opening, returning to the foreground, reconnecting and approximately hourly. Offline devices keep the previous edition. If needed, open `/api/open.html` at the **same origin in the same profile** and return to the app. Leave the PWA installed and retain site storage.

Check that **+ Prepare** appears beside **Essences** and **All articles** before scrolling. Open and dismiss the chooser without starting work. Manual batches still use the home allowance and require a reachable home service. **Show more articles** still controls pagination.

## One-time Windows setup for a local operator

Use the standard installing account with an existing sign-in installation, Node 24, its installed build tools and a running reader on loopback port 5173. The installed supervisor launches the prebuilt `dist` directly. The production preview reads its files on request. No service restart, collector stop, sync barrier, library backup cycle or pairing change is part of a compatible update. Keep existing backups.

1. Obtain the independently approved tool revision and **both** SHA-256 values from the owner's verified handover. Use normal HTTPS to retrieve only `tools/reader-update.mjs` and `tools/reader-update.json` at that exact revision into a new, private, non-synced folder outside the application, data directory and Downloads. Match both byte hashes before executing anything. Never use a branch tip or trust a checksum obtained only beside its download.
2. Read the existing `Reading Box/startup-1/links.json` under local app data privately. Confirm the registered absolute Node executable, its trusted installation, application root and running reader. Never move or edit this registration. Leave the existing launchers alone.
3. Use the registered Node executable directly, with the full path to the verified script. The following examples shorten those paths. Supply the independently approved plan digest as 64 lowercase hex digits. Run `status` and `check` before initial use. Stop on any mismatch.
4. Create one additional ordinary per-user **Update Reading Box** Windows shortcut. Target the existing absolute Node executable. Its arguments are `"<absolute path to reader-update.mjs>" apply <plan-sha256> --wait`. Start in the private tool folder. Verify the shortcut target and arguments. A local operator can also invoke the same command directly and verify `status` afterwards.

```text
node reader-update.mjs status
node reader-update.mjs check <plan-sha256>
node reader-update.mjs apply <plan-sha256> --wait
node reader-update.mjs rollback
```

The shortcut runs only the pinned plan. It does not monitor a release feed. For a later approved compatible correction the operator can reuse the verified script, stage the new data-only plan, check it and replace the plan digest on this update shortcut. No change to sign-in, startup recovery, models, credentials, other shortcuts or the private network is involved.

Keep normal Windows security, certificate verification, download markings, Defender and execution policy in place. The updater needs no PowerShell, administrator access, shell wrapper or exclusions. Stop on a security warning, leave the item quarantined and investigate privately. Do not use a development launch or npm rebuild over an updated installation. Those commands would rebuild the original source edition.

## Boundaries and recovery

- The supported **host** is `978704a4406d98a3e9a6029430ab0d42287dc74e`. The first **reader** is `bdcd8ea2cb95926635077bf653853ad7ddf59fc1`. The two versions intentionally differ. This mechanism does not modify the installed source tree. No new dependencies, installed service, application endpoint or release asset are needed.
- The approved plan digest authenticates the target revision, sequence, input paths and SHA-256 values for every changed source and output. The trust anchors are the independently verified utility, approval digest, existing local account, Node and installed dependencies. This is owner pinning, with no automatic trust in a remote checksum or protection against a compromised Windows account.
- Only existing presentation components and styles are eligible. The tool checks the base application, service, lockfile, startup code and shared reader files. It downloads only the listed source bytes from the fixed GitHub repository and full revision, over HTTPS without credentials or redirects. It builds privately using the existing Vite and checks the resulting shell, remaining static files and current loopback responses before switching. No library data is read or sent.
- The initial worker is pinned to the exact original 1.0 Windows or Linux build. The order of two cached asset URLs differs across these builds. Rollback always restores the original bytes on that host.
- The tiny `.reader-updates` directory under the host folder contains the updater's separate SQLite lock and recovery journal. Preserve this directory. The journal records the previous page and worker, immutable asset hashes and highest approved sequence. Repeated application of the current pin is safe. A lower or conflicting sequence cannot be applied even after rollback.
- Old hashed assets stay available for previously opened tabs. The tool places the new script and style first, then replaces the page and finally the worker with individual same-volume renames. It verifies the served bytes. A failed switch restores the previous edition where possible. After interruption, `status` reports pending recovery. With the reader service available, `rollback` or another approved `apply` first restores and verifies the previous edition **only**. Check status again before a fresh attempt.
- For an intentional one-step reversal, use `rollback` on just the affected computer and refresh its clients as above. This uses retained files and loopback only. Never restore a database for an interface rollback. If verification or recovery cannot finish, preserve both the installation and journal and stop. Resolve the reported issue before continuing.

## Reviewing another version

Prepare an increasing, cumulative plan against the same host. Independently review the full diff. Build clean production copies of both releases on Windows and compare with the staged build. Pin the exact changed presentation sources and four reader outputs. The shared runtime, worker support files, public launch page, service, data and browser contracts, permissions, authentication, dependencies, AI rules and startup must remain compatible. Stop for a separate upgrade review if the change exceeds these bounds.

Run `node --test tests/startup/reader-update.mjs` with full Git history, the locked npm cache from `npm ci`, Node 24, tar and Edge on Windows or Playwright Chromium on Linux. The tests assemble a disposable original host, use Git blobs in place of network downloads and exercise paired fictional profiles, offline reopening, fault recovery and rollback.
