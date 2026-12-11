// The one value a check fixture may write, so it can be drawn on a screen a press reaches.
//
// `orca plugin check` mounts the panel and reads what it draws; it sends no gestures. Two screens
// on this panel exist only after a press - the new-team box, and the section's preset listing -
// so the fixture names one here and the panel opens it at mount, on the worker's answers alone.
// Nothing in Orca writes this key, and the mount that reads it clears it, so an ordinary panel -
// and every mount after the one that was seeded - starts closed with nothing asked.

/** The plugin storage key the check fixture names its screen under. */
export const CHECK_SCREEN_KEY = "checkScreen";

/** The one screen a check fixture asks for: the new-team box, open. */
export const CHECK_NEW_TEAM_SCREEN = "new-team";
