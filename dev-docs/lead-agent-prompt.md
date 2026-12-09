# Development handoff prompt

Build the end-to-end MVP first, then complete Agent Profiles against the
owner's plugin brief and `dev-docs/recovery-build-plan.md`. Start by checking the
live git state and the next unfinished slice; do not restart completed
write-boundary work.

Before every dispatch, read the relevant plan slice and name its acceptance
case in the worker brief. Assign one small outcome, its allowed files, exact
focused checks and exclusions. Split work that is too large for one coherent
attempt. Review each finished UI or installation slice at a pinned revision,
verify after the writer settles, and proceed only when its dependencies pass.

Fix demonstrated blockers and regressions. Record non-blocking findings
without opening another round of speculative hardening or wording tests.
Keep the plan and handoff status current as slices pass. Follow the repository
instructions and do not load, install, enable or approve the plugin. The owner
performs the live checks and authorizes release actions.

The preview token binds the preview to the target and proposed bytes; it does
not authenticate a person's confirmation. The panel owns confirmation.

Agent Profiles refuses a save when bytes of the approved file differ at its final pre-write check; an external write after that check and before rename can still be overwritten without detection.
