// The badge vocabulary: which of a profile's slots a badge speaks for, what a badge says about a
// slot, and what colour it wears for it.
//
// One table, read by the panel and by the viewer's frame. It used to exist twice, and the two copies
// drifted: the frame's said one thing and the panel's another about the same validator entry, which
// is how one fact ended up with three phrasings on two screens. A surface adds no rules of its own
// (amendment 55), and a badge adds no facts of its own either, so both screens read these words.
//
// A badge reports one slot at one layer, and the layer is half of the fact. Saying which slot is
// wrong without saying what was established about it let an agent nobody could check read as an
// agent that is missing, which is a claim about the owner's machine that nothing ever made. So a
// slot nobody could ask about reads `not checked here`, and `missing` belongs to no slot at all.
//
// Browser-safe: it imports no runtime code.

import type { ValidationIssue } from "./schema.ts";

/** How a badge is drawn, so a stylesheet can colour it without reading the label. */
export type BadgeTone = "problem" | "warning" | "neutral";

/** The layer a badge was earned at, including the one that is not a layer at all. */
export type BadgeLayer = ValidationIssue["layer"] | "unverified";

/**
 * The slots a badge reports, most consequential first: no agent means nothing runs, and a member
 * with no `whenToUse` can never be chosen by the lead.
 */
export const BADGE_SLOTS = ["agent", "whenToUse", "model", "effort"] as const;
export type BadgeSlot = (typeof BADGE_SLOTS)[number];

/**
 * What each slot at each layer establishes, in the words the badge shows.
 *
 * `incomplete` is a slot the file carries and leaves blank, `host` is a value this machine turned
 * down, `unverified` is nobody having been able to ask, and `structure` is a value too malformed
 * to use.
 *
 * A slot carries a label only at a layer the rules can raise it at, which is not every layer for
 * every slot. `incomplete` is raised at `agent` and nowhere else: an `agent` the file omits
 * altogether is refused by the shape rules, and `model` and `effort` are legitimately absent - the
 * agent's own default runs and the agent's own effort goes with it - so a label for them there
 * would be a word for a finding the rules cannot make. `whenToUse` is nobody's host rule, so it is
 * raised at `structure` only. The set is checked against the validator's own answer in
 * `tests/badges.test.ts`, which is what keeps this table from growing a label, or losing one,
 * that nothing on any disk can earn.
 *
 * The one phrase for one fact: a slot left blank is `left blank`, the word the file's own field row
 * uses (`FILE_SAYS_BLANK`). It is not `missing`, which is absence wording about a key the frame has
 * seen, and not `not chosen`, because choosing is what the lead does with a member and says nothing
 * about what the author wrote.
 */
export const BADGE_LABEL: Record<BadgeSlot, Partial<Record<BadgeLayer, string>>> = {
  agent: { structure: "agent unusable", host: "agent not offered", incomplete: "agent left blank", unverified: "agent not checked here" },
  whenToUse: { structure: "whenToUse empty" },
  model: { structure: "model unusable", host: "model not offered", unverified: "model not checked here" },
  effort: { structure: "effort unusable", host: "effort refused", unverified: "effort not checked here" },
};

export const BADGE_TONE: Record<BadgeLayer, BadgeTone> = {
  structure: "problem",
  host: "warning",
  incomplete: "warning",
  unverified: "neutral",
};

/** The entries a badge can be earned from, one per slot, at the path that names the field. */
export type SlotEntry = { path: string; layer: BadgeLayer };

/** One badge: what the validator established about the slot it got to. */
export type Badge = { tone: BadgeTone; label: string };

/**
 * The badge for one member or the lead: the first slot with something to report decides both the
 * label and the colour, and the layer is what the label claims. A member with entries the badge
 * has no slot for still says so rather than going quiet. A member with nothing at all to report
 * earns no badge: `OK` is the absence of a badge, not a badge of its own.
 */
export function badgeFor(path: string, entries: readonly SlotEntry[]): Badge | undefined {
  for (const slot of BADGE_SLOTS) {
    const entry = entries.find((each) => each.path === `${path}.${slot}`);
    if (entry === undefined) continue;
    const label = BADGE_LABEL[slot][entry.layer];
    // The first slot with something to report is the one the row speaks for, so an entry at that
    // slot whose layer the table has no word for is not passed over in favour of a later slot: it
    // sends the person to the list, which is what an entry the frame cannot name deserves.
    return label === undefined ? { tone: BADGE_TONE[entry.layer], label: "read the list" } : { tone: BADGE_TONE[entry.layer], label };
  }
  // An entry the badge has no slot for - `members.3` itself, or a field the validator invented -
  // still sends the person to the list rather than leaving the row looking clean.
  const first = entries.find((each) => each.path === path || each.path.startsWith(`${path}.`));
  return first === undefined ? undefined : { tone: BADGE_TONE[first.layer], label: "read the list" };
}
