# Build status

The recovery baseline is `04e49c6`. The shared schema, readiness reporting,
CLI, read-only MCP tools, preview/save contract and activation write boundary
are present. The changed member toggle still bypasses preview. The UI
authoring, lead installation and dispatch needed for the MVP are unfinished.
The ordered work and acceptance cases live in `docs/recovery-build-plan.md`;
the owner's brief remains the authority.

At the baseline, independent verification reports build, tests, typecheck,
plugin check, validation and teams passing, with two spelling-tier tests
skipped. These are historical results, not claims about a later revision.
Run the plan's gates on the candidate being handed off.

The write boundary's accepted limits are in D75 and
`docs/worker-save-contract.md`. The previous detailed, private review report
is retained locally as `local/build-status-04e49c6.md`; it is not a
publishable artifact and is not required to follow the plan.

No owner live walkthrough is claimed. The owner performs the live MVP walkthrough,
including the opt-in Team view, lead installation and observed dispatch.
