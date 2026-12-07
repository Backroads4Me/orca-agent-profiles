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
