# Development handoff prompt

Build the end-to-end MVP first, then complete Agent Profiles against the
owner's plugin brief and `dev-docs/recovery-build-plan.md`. Start by checking
the live git state and slice 2. The provider and nonblocking worker host-facts
dependency exist, but the panel does not use the provider and there is no first-team UI.
Do not restart completed write-boundary or provider work.

Start with **slice 2A only**: a read-only worker request for real presets and
installed-agent results, with fake-host tests. When it passes, follow 2B and
2C in order to deliver the real panel preview and confirmed save. The panel
integration test must exercise the actual panel and worker, not a stand-in.
Do not add provider hardening, general editing or installation to those tasks.

The existing changed-member toggle writes without preview. Treat it as an
unfinished safety gap and complete 2D before the editing flow is handed off.
Do not report an MVP until installation, dispatch and the owner's live checks
also pass.

Before every dispatch, read the relevant plan slice and name its acceptance
case in the worker brief. Assign one small outcome, its allowed files, exact
focused checks and exclusions. Tell the worker to stop after that outcome and
report its revision and results, not to take the next task. Split work that is
too large for one coherent attempt. Review each finished UI or installation
milestone at a pinned revision, verify after the writer settles, and proceed
only when its dependencies pass.

Fix demonstrated blockers and regressions. Record non-blocking findings
without opening another round of speculative hardening or wording tests.
Keep the plan and handoff status current as slices pass. Follow the repository
instructions and do not load, install, enable or approve the plugin. The owner
performs the live checks and authorizes release actions.

The preview token binds the preview to the target and proposed bytes; it does
not authenticate a person's confirmation. The panel owns confirmation.

Agent Profiles refuses a save when bytes of the approved file differ at its final pre-write check; an external write after that check and before rename can still be overwritten without detection.
