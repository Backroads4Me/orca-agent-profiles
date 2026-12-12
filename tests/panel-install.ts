// The install half of a panel test: the confirm a press of Install gets from a worker the test has
// not scripted beyond that, and the two presses that put the draft on disk.
//
// The panel has one write control. Its first press asks the worker what would change and writes
// nothing; the Confirm that follows saves the team file and then installs it. So a test that means
// to write presses both, and a test that only reads the screen presses neither.
//
// The confirm a test is not reading is answered here so that each file's own mock stays about the
// thing that file tests. The bot's name is read from the same listing the worker reads it from, and
// the size of the roster comes from the file the test is mounted on, so a stub says nothing about
// this team that its own bytes do not say.
import type { TestPanel } from "orca/testing";
import type { BotChoices, BotInstallAnswer, BotInstallInput } from "../src/shared/protocol.ts";

/** The digest a confirm hands back, which is what the install press carries with it. */
export const CONFIRM_HASH = "c".repeat(64);

/**
 * The answer of a worker that has nothing else to say about this install: the bot the file names,
 * named as Orca's listing names it, the roster that rides along with it, and the team file itself
 * among the files whose bytes would change when the request carried a document, because a document
 * is a screen holding edits that are not on disk yet. A request that carried none is answered by
 * the bot as it already stands, which is what the file on disk describes.
 */
export function installConfirm(options: {
  bot: string;
  listed: BotChoices;
  memberCount: number;
}): (input: BotInstallInput) => BotInstallAnswer {
  const known = options.listed.state === "ready" ? options.listed.bots.find((bot) => bot.id === options.bot) : undefined;
  return (input) => ({
    state: "confirm",
    bot: options.bot,
    botName: known?.name ?? "",
    memberCount: options.memberCount,
    confirmHash: CONFIRM_HASH,
    files:
      input.action === "confirm" && input.doc !== undefined
        ? [{ path: input.target?.path ?? "the team file", overwrite: true }]
        : [],
    registerTool: true,
  });
}

/** The button the panel's one write control draws, or nothing when the panel draws none. */
export function installButton(view: TestPanel): ReturnType<TestPanel["find"]> {
  return view.find({ type: "Button", text: /^Install/ });
}

/** The Confirm that stands under a confirm, or nothing when none is being asked. */
export function confirmButton(view: TestPanel): ReturnType<TestPanel["find"]> {
  return view.find({ type: "Button", text: "Confirm" });
}

/**
 * The two presses that put the draft on disk: Install asks the worker what would change and writes
 * nothing, and Confirm saves the team file and then installs it. A test that means to write presses
 * both through here, and a test that means to look presses only the first.
 */
export async function pressInstall(view: TestPanel): Promise<void> {
  await view.press({ type: "Button", text: /^Install/ });
  await view.settled();
  if (confirmButton(view) === null) throw new Error("pressing Install drew no confirm to answer");
  await view.press({ type: "Button", text: "Confirm" });
  await view.settled();
}

/**
 * Where a test's own presses begin in a record of every install request the panel made.
 *
 * The panel asks the worker's read-only `confirm` for itself each time it comes to hold a file, on
 * Reload and after an install, so a record of every install request holds the screen's own asking
 * before anyone pressed anything. A test takes this mark before it presses and reads the record
 * from there, so its claim about a press stays a claim about that press alone.
 */
export function pressMark(asked: readonly unknown[]): number {
  return asked.length;
}
