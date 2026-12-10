# Lead handoff prompt

Read `dev-docs/plan.md`. It is the only plan and the only status record. Work
the first slice whose status is not "done", and nothing else.

For that slice, give one worker one outcome: the slice row, the files it may
change, the done check and the exact commands to run. Tell the worker to stop
after that outcome and report its commit and the real command output. When the
done check passes, set the slice's status to "done" in the plan and commit.

Fix only what blocks the done check. Put anything else on the plan's "Later"
list. Do not start reviews, wording tests or hardening rounds outside S2 and
S5. Do not load, install, enable or approve the plugin; the owner does the
live checks at S3 and S6.
