/** What came back for a signed transaction. */
export type Outcome<T> = { data: T } | { failure: unknown };

/**
 * The last transaction each account signed in one panel, running or done. It stays while another account is shown, so
 * that a person who comes back sees it instead of an empty form that invites to pay again.
 */
export function lastSent<T>() {
  const runs = new Map<string, Promise<Outcome<T>>>();
  return {
    start(accountId: string, request: Promise<T>): Promise<Outcome<T>> {
      const run = request.then((data) => ({ data }), (failure: unknown) => ({ failure }));
      runs.set(accountId, run);
      return run;
    },
    of: (accountId: string): Promise<Outcome<T>> | undefined => runs.get(accountId),
    /** Once a person has seen it, its own card shows it, or a new review begins. */
    forget: (accountId: string): void => { runs.delete(accountId); }
  };
}
