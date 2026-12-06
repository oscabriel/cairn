interface PointerMove {
  readonly pointerType: string;
}

export const hovered =
  <Msg>(message: Msg) =>
  (event: PointerMove): Msg | undefined =>
    event.pointerType === "touch" ? undefined : message;
