// The facts a team file may leave out, and what each one means when it does.
//
// These sit apart from `schema.ts` for one bundleable reason: the components panel is a browser
// file with a 1 MiB ceiling (amendment 53), and `schema.ts` imports zod. A panel that imported a
// default straight from the module that defines the validation schema would carry the whole
// validator into the file the renderer loads - 700 KiB of it - and pass every type check while
// doing so. `schema.ts` imports and re-exports these, so the literals keep exactly one owner and
// the schema remains the place a field's meaning is decided.
//
// The rule each of them encodes is the ruling's: a field the file does not carry has a default,
// and it is the schema's place to say what that default is. A surface that turns the file's
// silence into its own answer - `dispatchSkill` read as `false`, a mode read as some other mode -
// is stating a fact about the owner's team that nobody established.

/** The project modes a lead may ask for. */
export const PROJECT_MODES = ["pr-only", "local-merge", "read-only"] as const;

/** A lead's project mode, one of the three the schema admits. */
export type ProjectMode = (typeof PROJECT_MODES)[number];

/**
 * What `dispatchSkill` means when the file does not say: enabled (design part 2,
 * `dispatchSkill? (default true)`). The field is optional on disk, and a surface that turned the
 * file's silence into `false` would be reporting that the lead does not dispatch a skill because
 * this plugin looked and found none - which it did not do, and cannot.
 */
export const DISPATCH_SKILL_DEFAULT = true;

/** The mode the plugin runs in when the lead's `defaults` do not name one (design part 2). */
export const PROJECT_MODE_DEFAULT: ProjectMode = "pr-only";

/**
 * How a member may be chosen, the two tokens the schema admits. The literal lives here and
 * nowhere else so the schema, the viewer and the owner's CLI read the same pair: `schema.ts`
 * builds its enum from this tuple rather than spelling the words again.
 */
export const SELECTIONS = ["auto", "named-only"] as const;

/** One way a member is chosen, one of the two the schema admits. */
export type Selection = (typeof SELECTIONS)[number];

/**
 * What `selection` means when the file does not say: the lead may choose the member. The
 * field is optional on disk, so a surface that printed a chosen value here would be
 * reporting a decision the author never made; the default is named and labelled instead.
 */
export const SELECTION_DEFAULT: Selection = "auto";

/**
 * What `enabled` means when the file does not say: the member is shown to the lead. A
 * member the file never mentions is present, not hidden, and a surface that read the
 * silence as `false` would report the lead as unable to choose someone the team holds.
 */
export const MEMBER_ENABLED_DEFAULT = true;

/**
 * What `pinned` means when the file does not say: the member may fall back. Pinning is the
 * author's choice to forbid a fallback, so silence leaves the fallbacks the file lists in play.
 */
export const MEMBER_PINNED_DEFAULT = "not pinned";

/**
 * The words a surface calls the lead where the team file names it none. The shipped preset ships
 * no `lead.name`, so a team a new user makes from it needs one neutral way to be spoken about
 * until that person writes a name of their own: this names the role and no person.
 */
export const LEAD_NAME_FALLBACK = "the lead";


/** What a surface says for a key the file never mentions. */
export const NOT_SAID = "the file does not say";

/**
 * The one sentence a field prints when the file is silent about a key whose meaning the schema
 * decides. Every surface that shows one of the defaults above says it this way, so a bare token on
 * one screen is never another screen's labelled default: the value is printed with whose value it
 * is, and a reader is never left to work out whether the file said it.
 */
export function defaultedText(value: string | boolean): string {
  const named = typeof value === "boolean" ? (value ? "enabled" : "disabled") : value;
  return `${named} (the default: ${NOT_SAID})`;
}
