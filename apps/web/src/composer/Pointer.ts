// The pointer rule the composer's menus and pickers share: a row follows the mouse (or a pen) as it
// moves over it, as t3code's `onMouseMove` highlight does, while a finger dragging over the list
// leaves the highlight alone, so a scroll on a phone does not move it.

/** What a `pointermove` handler reads of the event. */
interface PointerMove {
  readonly pointerType: string;
}

/** A `pointermove` handler that sends `message` for a mouse or a pen, and nothing for a finger. */
export const hovered =
  <Msg>(message: Msg) =>
  (event: PointerMove): Msg | undefined =>
    event.pointerType === "touch" ? undefined : message;
