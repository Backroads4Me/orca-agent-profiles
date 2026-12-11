// The plugin's whole button theme, in one place.
//
// The plugin draws buttons on two surfaces, and each can only be styled one way, so the theme is
// expressed twice from one file and never at the button itself:
//
//   - The panel is a components panel. It owns no stylesheet: a button looks the way the host's
//     kit draws its `variant` and `tone`, and those two props are the only style a panel button
//     can carry. The host fills `solid` with `tone="accent"` from the active theme's own primary
//     paint with that theme's text colour for it, and draws `outline` as a hairline border over
//     the canvas with the theme's own hover and focus ring. A `solid` with no tone is the theme's
//     quiet grey fill, so nothing here is ever drawn that way: a filled button says "press this
//     one", and a grey one that says it is the all-black button this theme refuses.
//   - The custom editor is an HTML frame with a stylesheet, `src/editor/team-editor.css`. There
//     the same two styles are drawn from the `data-button` attribute, and every colour in them is
//     a theme variable Orca hands a frame, each with a fallback for the case where a variable is
//     absent. The frame never paints a colour the theme has not offered.
//
// One rule holds across both surfaces: a view or a confirm draws at most one filled button, the
// press the person is being asked to make now. Everything else it offers is outlined, so it is
// still visibly a button - a border, a hover, a focus ring, and a disabled state that reads as
// disabled - without competing with the one press.
//
// A test walks every button the panel and the frame draw against this file, so a button styled
// outside it fails rather than turning up on the owner's screen.
import type { ButtonProps } from "orca";

/** The two styles a button may carry. `danger` is a secondary that takes something away. */
export type ButtonStyle = "primary" | "secondary";

/** The kit props of the screen's one filled press: the theme's primary paint, its own text on it. */
export const PRIMARY_BUTTON: Pick<ButtonProps, "variant" | "tone"> = { variant: "solid", tone: "accent" };

/**
 * Every press that is not the one the screen is asking for: the host draws this variant as a
 * hairline border with no fill of its own, so it reads as a button and stays out of the way.
 */
export const SECONDARY_BUTTON: Pick<ButtonProps, "variant"> = { variant: "outline" };

/**
 * Takes something out of the file. It is a secondary press with the theme's danger colour laid
 * over it: still bordered, still no fill fighting the screen's one primary.
 */
export const REMOVE_BUTTON: Pick<ButtonProps, "variant" | "tone"> = { variant: "outline", tone: "danger" };

/** The attribute a frame's button carries its style on, which is what the stylesheet reads. */
export const BUTTON_STYLE_ATTRIBUTE = "data-button";

/** The styles the frame's stylesheet paints, and the only values `data-button` may hold. */
export const FRAME_BUTTON_STYLES: readonly ButtonStyle[] = ["primary", "secondary"];

/**
 * The style a drawn panel button carries, or null when it carries a style this theme does not
 * know. A test hands it every button's props, so a button drawn with the host's default, or with
 * a fill nobody chose, is named instead of shipped.
 */
export function buttonStyleOf(props: Pick<ButtonProps, "variant" | "tone">): ButtonStyle | null {
  if (props.variant === PRIMARY_BUTTON.variant && props.tone === PRIMARY_BUTTON.tone) return "primary";
  if (props.variant === SECONDARY_BUTTON.variant && (props.tone === undefined || props.tone === REMOVE_BUTTON.tone)) {
    return "secondary";
  }
  return null;
}
