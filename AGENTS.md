# Orca Agent Profiles

Workspace rules: `../AGENTS.md`.

- The specification is the owner's plugin brief, kept outside this repository
  among the Orca operations notes. Read it before any change; where this
  repository and the brief disagree, the brief wins
  until Ted changes it. Ted approved a rescoped MVP on 2026-12-09:
  `dev-docs/plan.md` sets scope and order, and the brief's deferred parts wait
  until the MVP passes the owner's live checks.
- This plugin is meant for publication. No plugin code, skill, prompt, test
  fixture or bundled team may contain `rusty`, Ted's paths, host names or
  model ids. Ted's own team file is generated into `local/`, which is
  ignored by git.
- Use the Orca CLI as `$ORCA_CLI_COMMAND`, else `~/.local/bin/orca-ide`.
  Never run a bare `orca`.
- Tests run against fake `orca-ide`, `pi` and `agy` executables; no test
  touches the live Orca install, a bot folder or `~/.orca`.
- Do not load, install or enable this plugin in Orca, and do not pass
  `--approve`; Ted does that.
- No em dashes. Comments and docs state current truth in the present tense.
