const MAX_PINS = 1024;

export class RunPins<A> {
  private readonly pins = new Map<number, { key: string; value: A }>();

  get(conversationId: number, key: string, compute: () => A): A {
    const pinned = this.pins.get(conversationId);

    if (pinned?.key === key) {
      return pinned.value;
    }

    const value = compute();

    this.pins.delete(conversationId);
    this.pins.set(conversationId, { key, value });

    if (this.pins.size > MAX_PINS) {
      const [oldest] = this.pins.keys();

      if (oldest !== undefined) {
        this.pins.delete(oldest);
      }
    }

    return value;
  }

  clear(): void {
    this.pins.clear();
  }
}
