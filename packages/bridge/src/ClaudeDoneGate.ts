import type { TurnSink, TurnWriter } from "./ClaudeStream.ts";

type TurnEvent = Parameters<TurnSink["push"]>[0];

export class DoneGate implements TurnWriter {
  readonly #sink: TurnWriter;
  #held: Array<TurnEvent> = [];
  #holding = false;
  #endHeld = false;

  constructor(sink: TurnWriter) {
    this.#sink = sink;
  }

  get holding(): boolean {
    return this.#holding;
  }

  push(event: TurnEvent): void {
    if (event.type === "done") {
      this.#holding = true;
    }

    if (this.#holding) {
      this.#held.push(event);
    } else {
      this.#sink.push(event);
    }
  }

  end(): void {
    if (this.#holding) {
      this.#endHeld = true;
    } else {
      this.#sink.end();
    }
  }

  release(): void {
    const held = this.#held;
    const ended = this.#endHeld;

    this.#held = [];
    this.#holding = false;
    this.#endHeld = false;

    for (const event of held) {
      this.#sink.push(event);
    }

    if (ended) {
      this.#sink.end();
    }
  }
}
