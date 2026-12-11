// Asking a worker a question the way a screen does.
//
// The stand-in host itself lives in `dev/worker-host.ts`, because the panel check fixture's
// answers are built the same way a test asks a worker: `dev/panel-answers.ts` drives these same
// handlers over the fixture files. The two callers share one host so a screen's answer and a
// test's answer cannot drift into two different stand-ins. The rules that make the driver worth
// using - the handler is in the path, and the input arrives as one JSON value - are spelled out
// there.

export { askWorker, mockOrca, type MockOrca } from "../dev/worker-host.ts";
