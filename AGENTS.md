# Codex repository guidance — Reading Box

Read `PRODUCT_SPEC.md` before planning or making code changes. It is the current product source of truth. Read `CODEX_START_HERE.md` for the initial task and development sequence.

## Working agreement
- Build the product described in `PRODUCT_SPEC.md`; do not invent user requirements or silently replace agreed features.
- **Explicitly exclude 'Ask your library'** from the initial project and roadmap. Do not add cross-article AI chat or generic social-feed features.
- Prioritise one working, polished vertical slice over a large set of incomplete screens.
- Use plan-first development: document proposed stack, architecture, risks, milestones and validation strategy. Distinguish confirmed facts from assumptions. Get owner approval before major architectural commitments, public deployments or paid services.
- Prefer a cross-device, responsive PWA for Android and Windows unless a documented feasibility finding supports a different approach.
- Respect publisher permissions and law. No paywall bypass or dependency on undocumented Substack APIs. Do not scrape protected comments or paid content.
- Do not call an article 'full' unless all accessible source content has been retrieved. Display honest fallbacks.
- Keep AI summarisation on demand and cache per article/version, model and stage. Never put real API keys into frontend bundles, sample files, Git, logs or test fixtures.
- Make the no-credentials demo usable with deterministic mocked summaries and seeded local content. Clearly label demo content.
- Add tests for important logic and end-to-end user flows. Run applicable formatter, lint, typecheck, unit and UI tests; report what ran and what could not run.
- Preserve accessibility and keyboard navigation, responsive layout, loading/empty/error states and privacy.
- Prefer small, reviewable changes. Explain trade-offs and deviations.
- Keep README and technical decisions updated as architecture evolves. Ask for user approval of material scope changes.

## Standing owner authorisation

For work the owner requests on Reading Box, routine development, local and hosted testing, commits, pushing a feature branch to the maintained repository, opening or updating a PR, merging after checks pass and reversible local deployment are authorised. Carry those steps through without asking for routine confirmation again. This applies to Reading Box only. A narrower instruction in the current task takes precedence.

- Use the current maintained base and a clean branch. Review the exact diff, run relevant checks, confirm required hosted checks on the final PR head and check for unresolved reviews or conflicts. Merge that reviewed head only. Respect repository protections.
- Before a local switch, identify the active installation, authoritative data and source version. Stop the correct service cleanly, verify a complete fresh backup, preserve previous releases and backups, and confirm rollback is possible. Preserve pairings, device identities, the library, progress, retained readings, billing, provider settings and private networking. Verify a single intended collector, correct reader and retained state after startup. Follow the coordinated switch procedure for multi-device changes.
- Pause for specific owner approval before destructive or irreversible work, accepting a risk of data loss, spending money, enabling a paid service, public deployment or increased network exposure. Do not overwrite user changes, rewrite shared history, merge failing checks or weaken security. Stop if the database is ambiguous, a backup cannot be verified or recovery is uncertain.
- Keep private articles, subscription lists, identifiers, diagnostics, receipts, credentials, machine-specific paths, databases and backups off GitHub and out of CI artifacts, logs and chat. Use fictional fixtures and approved public examples. Keep personal inference local with external generation disabled and no automatic fallback.
- During requested personal reading work, the owner authorises using the paste tool to review and save a missing Essence. Match the article and revision, use permitted material, preserve existing readings and verify the saved result. Ask for private input only when necessary. This does not start unattended scraping or change source permissions.

## Current handover

Start with [home Essence recovery](docs/HOME_ESSENCE_RECOVERY.md), the Windows release guide and the current product spec. Inspect the live registration before any deployment. Earlier Phase 0 prompts are historical.
