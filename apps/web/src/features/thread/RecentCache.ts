export interface RecentCache<Value> {
  readonly get: (key: string, make: () => Value) => Value;
  readonly size: () => number;
}

export const recentCache = <Value>(limit: number): RecentCache<Value> => {
  const held = new Map<string, Value>();

  return {
    get: (key, make) => {
      const found = held.get(key);

      if (found !== undefined) {
        held.delete(key);
        held.set(key, found);

        return found;
      }

      const made = make();

      held.set(key, made);

      if (held.size > limit) {
        const oldest = held.keys().next();

        if (oldest.done !== true) {
          held.delete(oldest.value);
        }
      }

      return made;
    },
    size: () => held.size,
  };
};
