// Share only concurrent work for the same object. Distinct session records
// retain their own authorization, handles and lifecycle state.
export function singleFlight<Key extends object, Result>(
  work: (key: Key) => Promise<Result>,
): (key: Key) => Promise<Result> {
  const pending = new WeakMap<Key, Promise<Result>>();
  return (key) => {
    const existing = pending.get(key);
    if (existing) return existing;
    const fresh = Promise.resolve().then(() => work(key)).finally(() => {
      pending.delete(key);
    });
    pending.set(key, fresh);
    return fresh;
  };
}
