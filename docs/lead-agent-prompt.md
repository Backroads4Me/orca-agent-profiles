# Development handoff

Follow `docs/recovery-build-plan.md` for the current state, ordered tasks,
owner decisions and verification gates. The brief remains the acceptance
authority. A single developer can do the work; a team of agents is optional.

Do not load, install, enable or approve the plugin. Tests use fake host
executables and temporary files. The owner performs the live Orca checks.

The worker's preview token binds the preview to the target and proposed bytes;
it does not authenticate a person's confirmation. The panel owns its explicit
confirmation step.

Agent Profiles refuses a save when bytes of the approved file differ at its final pre-write check; an external write after that check and before rename can still be overwritten without detection.
