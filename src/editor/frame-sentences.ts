// The frame's approved sentences: the closed set of words the custom editor may put in front of a
// person, one entry per word, each recorded with the source literal it has to still be written from.
// A word is approved by being this text, with holes only where the answer and not the frame supplies
// the characters: `#` is a count, which the editor's test compares with the length of the list it
// numbers, and `{a|b}` is a form the answer enumerates. Nothing else is the frame speaking, so an
// unlisted verdict word fails on the structure of the words it lives in rather than on somebody
// remembering to forbid the word.
//
// Two suites read this. `tests/team-editor.test.ts` holds the enforcement: it mounts the frame, walks
// every word a person can read off the mounted page - the headline, the card headings, the line a card
// shows when it has nothing to list, the field labels, the badges, the fold's word, the refused page -
// and requires this set to equal what the page draws, in both directions. The set's authority is that
// walk, so it stays in that file; what lives here is the data the walk judges. The manifest suite reads
// the same set to hold the frame's words against the shared claim vocabulary, through
// `frameClaimViolations` below. The frame itself imports none of this, and the editor's sources test
// fails if it ever does: a frame that carried its own approval list would approve itself.
//
// What this module is NOT. It is not `tests/prose-corpus.ts`, which is the export scrubber's
// adversarial corpus - near-miss guidance strings that live in real team files, written to sit as close
// to each secret class as ordinary English gets, and used to seed the P1 generator in
// `tests/prose-language.ts`. Its entries are things a *team file* may say that the scrubber must not
// call definite; they are seed material, not a claim list, and most of them have nothing to do with a
// screen. Comparing a claim list against that corpus returns zero hits for a reason that means nothing.
// The two files answer different questions: this one asks what the frame may say about a file, that one
// asks whether the scrubber survives prose it has not seen. Name the one you mean.
//
// What this list cannot do, stated where it is kept: putting a word on it is an approval, not a proof.
// A sentence false about the file, written into the frame's sources *and* onto this list, passes every
// test here - the list is held against the frame's words, and a wrong word the frame agrees to is still
// a wrong word it agrees to. So the list answers "may the frame say this", never "is this true":
// whether a claim about a file is established belongs to the worker's answer and to the state table
// (D63, D68), and the rules' own messages belong to `CLAIMS`, not here. What the list does buy is that
// new prose on a page cannot arrive unannounced, and that the enumeration cannot be narrowed quietly,
// because it comes off the mounted page rather than from a list of node types somebody keeps.
// D70 holds the whole rule.

export type FrameSentence = {
  /** The words exactly as a source the frame reads writes them, so the readings over sources are exact. */
  readonly from: string;
  /** The words as a page must show them: `#` is a count, `{a|b}` is a form the answer enumerates. */
  readonly text: string;
  /** Why no page draws this, and what watches it instead. Checked: a marked word that is drawn fails. */
  readonly undrawn?: string;
  /** The claim turned inside out, for the entries that make a claim about the file. */
  readonly negations?: readonly string[];
};

export const FRAME_SENTENCES: readonly FrameSentence[] = [
  // What the frame calls its own parts of the page. A heading is the largest text on the screen and
  // the first thing a person reads, which is exactly why it carries a claim if any word does.
  { from: "Team", text: "Team" },
  { from: "What is wrong with this file", text: "What is wrong with this file", negations: ["Nothing is wrong with this file"] },
  { from: "Reported by the rules", text: "Reported by the rules", negations: ["Nothing was reported by the rules"] },
  { from: "Not checked on this host", text: "Not checked on this host", negations: ["Checked on this host"] },
  { from: "(no name)", text: "(no name)" },
  { from: "Hide", text: "Hide" },
  {
    from: "Show",
    text: "Show",
    undrawn: "the states the table mounts are all unfolded; the fold rows above read this word off the button they fold",
  },

  // The label beside each declared field: the words that tell a person which key of the file they
  // are reading, so a label that drifts from the key it names is itself a wrong claim.
  { from: "Name", text: "Name" },
  { from: "Description", text: "Description" },
  { from: "When to use", text: "When to use" },
  { from: "Not for", text: "Not for" },
  { from: "Agent", text: "Agent" },
  { from: "Model", text: "Model" },
  { from: "Model (intended)", text: "Model (intended)" },
  { from: "Effort", text: "Effort" },
  { from: "Instructions", text: "Instructions" },
  { from: "Writes", text: "Writes" },
  { from: "Folders", text: "Folders" },
  { from: "Selectable", text: "Selectable" },
  { from: "Fallback", text: "Fallback" },
  { from: "Enabled", text: "Enabled" },
  { from: "Icon", text: "Icon" },
  { from: "Color", text: "Color" },
  { from: "Bot", text: "Bot" },
  { from: "Dispatch skill", text: "Dispatch skill" },
  { from: "Project mode", text: "Project mode" },

  // What the frame says when the file said nothing. These are the frame's sentences, not the file's
  // silence: a value the file carries is the file's text, and a value the schema would have refused is
  // the file's bytes, but a key that is missing is answered with words the frame chose. The words that
  // introduce a fallback line belong here too - the file wrote `fallback`, never `when`.
  { from: "the file does not say", text: "the file does not say", negations: ["the file says it"] },
  { from: "the file says it is blank", text: "the file says it is blank", negations: ["the file says it is not blank"] },
  { from: "enabled", text: "enabled" },
  { from: "disabled", text: "disabled" },
  { from: "agent", text: "agent" },
  { from: "model", text: "model" },
  { from: "effort", text: "effort" },
  { from: "when", text: "when" },
  { from: "${named} (the default: ${NOT_SAID})", text: "auto (the default: the file does not say)" },
  { from: "${named} (the default: ${NOT_SAID})", text: "enabled (the default: the file does not say)" },
  { from: "${named} (the default: ${NOT_SAID})", text: "pr-only (the default: the file does not say)" },

  // The words a badge wears. A badge is a thing the rules raised (D67), so each word names an entry
  // the validator can raise. The ones no state here raises carry the reason and are left to the table
  // of pairs in `tests/badges.test.ts`, which earns them from `validateTeam`.
  { from: "agent unusable", text: "agent unusable" },
  { from: "agent left blank", text: "agent left blank", undrawn: "no mounted state carries an `agent` the file filled with nothing; tests/badges.test.ts earns this pair from validateTeam" },
  { from: "agent not offered", text: "agent not offered", undrawn: "the frame has no host facts, so no host entry is ever raised; tests/badges.test.ts earns this pair from validateTeam" },
  { from: "agent not checked here", text: "agent not checked here" },
  { from: "whenToUse empty", text: "whenToUse empty" },
  { from: "model unusable", text: "model unusable", undrawn: "no mounted state refuses a model at the structure layer; tests/badges.test.ts earns this pair from validateTeam" },
  { from: "model not offered", text: "model not offered", undrawn: "the frame has no host facts, so no host entry is ever raised; tests/badges.test.ts earns this pair from validateTeam" },
  { from: "model not checked here", text: "model not checked here", undrawn: "no mounted state holds a model on its own; tests/badges.test.ts earns this pair from validateTeam" },
  { from: "effort unusable", text: "effort unusable", undrawn: "no mounted state refuses an effort at the structure layer; tests/badges.test.ts earns this pair from validateTeam" },
  { from: "effort refused", text: "effort refused", undrawn: "the frame has no host facts, so no host entry is ever raised; tests/badges.test.ts earns this pair from validateTeam" },
  { from: "effort not checked here", text: "effort not checked here", undrawn: "no mounted state holds an effort on its own; tests/badges.test.ts earns this pair from validateTeam" },
  { from: "read the list", text: "read the list" },
  { from: "hidden from the lead", text: "hidden from the lead" },
  { from: "may write", text: "may write" },

  // The sentences. Each says something about the file, so each is held to its words and to the
  // opposite that must never be acceptable.
  {
    from: "Nothing the rules refused about this file; it loads as a team.",
    text: "Nothing the rules refused about this file; it loads as a team.",
    negations: ["Something the rules refused about this file; it does not load as a team."],
  },
  {
    from: "Nothing the rules reported without refusing it.",
    text: "Nothing the rules reported without refusing it.",
    negations: ["Something the rules reported without refusing it."],
  },
  { from: "Nothing was left unchecked.", text: "Nothing was left unchecked.", negations: ["Much was left unchecked."] },
  {
    from: "Nothing is shown until the file can be read as a team.",
    text: "Nothing is shown until the file can be read as a team.",
    negations: ["Everything is shown although the file cannot be read as a team."],
  },
  {
    from: "This team has no members yet.",
    text: "This team has no members yet.",
    undrawn: "no state in the table mounts a team whose `members` array is empty; the reading over the sources is what watches this word",
    negations: ["This team has many members already."],
  },
  {
    from: "Waiting for Orca to send this file. Nothing has been read yet.",
    text: "Waiting for Orca to send this file. Nothing has been read yet.",
    undrawn: "every state in the table hands the frame a document; the reading over the sources is what watches this first screen",
    negations: ["Waiting for Orca to send this file. Everything has been read already."],
  },
  {
    from: '${String(problemCount)} ${problemCount === 1 ? "problem" : "problems"}: this file will not load as a team. Ask your agent to fix ${problemCount === 1 ? "it" : "them"}; this view cannot.',
    text: "# {problem|problems}: this file will not load as a team. Ask your agent to fix {it|them}; this view cannot.",
    negations: ["# {problem|problems}: this file will load as a team. Ask your agent to fix {it|them}; this view can."],
  },
  {
    from: '${String(reportedCount)} ${reportedCount === 1 ? "entry" : "entries"} reported. The file loads as a team, and each one is listed under the card it belongs to.',
    text: "# {entry|entries} reported. The file loads as a team, and each one is listed under the card it belongs to.",
    negations: [
      "# {entry|entries} reported. The file never loads as a team, and none of them is listed under a card it belongs to.",
      "# {entry|entries} reported. The file does not load as a team, and each one is listed under the card it belongs to.",
    ],
  },
  {
    from: 'Nothing was counted and nothing was reported. ${String(heldCount)} ${heldCount === 1 ? "value was" : "values were"} not checked on this host, so they are shown as unverified.',
    text: "Nothing was counted and nothing was reported. # {value was|values were} not checked on this host, so they are shown as unverified.",
    negations: ["Everything was counted and everything was reported. # {value was|values were} checked on this host, so they are shown as verified."],
  },
  {
    from: "Nothing was counted and nothing was reported.",
    text: "Nothing was counted and nothing was reported.",
    undrawn: "needs a file with nothing counted, nothing reported and nothing held, and the frame has no filesystem and no CLI to answer a host rule; the reading over the sources is what watches it",
    negations: ["Something was counted and something was reported."],
  },
  {
    from: "This file is not shown as a team. Ask your agent to fix the file; it is left exactly as it is.",
    text: "This file is not shown as a team. Ask your agent to fix the file; it is left exactly as it is.",
    negations: ["This file is shown as a team. Ask your agent to fix the file; it is not left as it is."],
  },
];
/**
 * The sentence turned into a matcher. `#` is a count, and `{a|b}` is one of the word forms the answer
 * enumerates in its own source - both are the answer's text, so everywhere the frame chose the words
 * the matcher is exact. A hole that matched "anything at all" was the leak: a clause slipped into it
 * and the sentence still matched, which is how a negation passed for the reading it denies.
 */
export function approvedPattern(text: string): RegExp {
  const escape = (chunk: string): string => chunk.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  let body = "";
  for (const part of text.split(/(#|\{[^}]*\})/)) {
    if (part === "#") body += "\\d+";
    else if (part.startsWith("{") && part.endsWith("}")) body += `(?:${part.slice(1, -1).split("|").map(escape).join("|")})`;
    else body += escape(part);
  }
  return new RegExp(`^${body}$`);
}

/** The sentence with the answer's choices made, so a synthetic probe reads as a real one would. */
export function concreteSentence(text: string): string {
  return text
    .split(/(#|\{[^}]*\})/)
    .map((part) =>
      part === "#" ? "1" : part.startsWith("{") && part.endsWith("}") ? part.slice(1, -1).split("|")[0]! : part,
    )
    .join("");
}
/**
 * Every way one approved word can be rendered on a page: each `{a|b}` hole taken with each of its
 * forms, and `#` standing for a count. The count is drawn as `1` because the question asked of these
 * strings is which words the frame says, not how many it counts; a count is held to the length of its
 * list by the editor's suite, which is where a number is behaviour.
 */
export function sentenceRenderings(text: string): string[] {
  let renderings = [""];
  for (const part of text.split(/(#|\{[^}]*\})/)) {
    const next: string[] = [];
    for (const seen of renderings) {
      if (part === "#") next.push(`${seen}1`);
      else if (part.startsWith("{") && part.endsWith("}")) {
        for (const form of part.slice(1, -1).split("|")) next.push(seen + form);
      } else {
        next.push(seen + part);
      }
    }
    renderings = next;
  }
  return renderings;
}

/**
 * Every word the frame is approved to say, in each form it can arrive in. A consumer that wants to
 * search the frame's own language reads this rather than parsing the editor's test file, which is data
 * to it and not a contract.
 */
export function frameClaimTexts(): string[] {
  const texts = new Set<string>();
  for (const sentence of FRAME_SENTENCES) {
    for (const said of sentenceRenderings(sentence.text)) texts.add(said);
  }
  return [...texts].sort();
}

/**
 * The cross-check a suite runs over the frame's words: no approved sentence may carry a phrase
 * the shared claim vocabulary forbids. The phrases are handed in, because that vocabulary
 * belongs to the claims and not to the frame - reading it from here would put one side of the
 * comparison inside the other and leave nothing to check the check.
 *
 * An empty list is a violation, not a pass: a guard that was handed nothing compared nothing, and the
 * way a cross-check like this starts passing for the wrong reason is by the other side going quiet. A
 * blank phrase is reported the same way, since it sits inside every sentence.
 *
 * A phrase is matched case-insensitively at word edges, the way the editor's own prose sweeps read a
 * page, so `clean` does not fire inside `cleanliness`: the vocabulary names the word it means.
 *
 * The `negations` of an entry are deliberately not scanned. They are the wording the probe requires to
 * be unacceptable - the reading turned inside out - and a page is never allowed to show them.
 */
export function frameClaimViolations(forbiddenPhrases: readonly string[]): string[] {
  if (forbiddenPhrases.length === 0) {
    return ["the forbidden phrase list is empty, so this compared the frame's words against nothing"];
  }
  const violations = new Set<string>();
  for (const raw of forbiddenPhrases) {
    const phrase = raw.trim();
    if (phrase === "") {
      violations.add(`the forbidden list carries a blank entry (${JSON.stringify(raw)}), which sits inside every sentence`);
      continue;
    }
    const escaped = phrase.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const pattern = new RegExp(`(?<![\\w-])${escaped}(?![\\w-])`, "i");
    for (const sentence of FRAME_SENTENCES) {
      for (const said of sentenceRenderings(sentence.text)) {
        if (pattern.test(said)) {
          violations.add(`"${phrase}" is forbidden and an approved sentence says it: ${sentence.text}`);
        }
      }
    }
  }
  return [...violations].sort();
}
