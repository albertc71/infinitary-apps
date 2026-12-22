/**
 * One read of the same facts at a time, however many ask (docs/secrets.md,
 * "One refresh at a time"). A caller never takes the answer of a read that
 * began before it asked, since what it asks about may have changed since, so
 * callers that arrive during a read share the one that follows it. A read
 * begun under an older `version` is out of date already: nobody new waits
 * behind it, and the next ask starts a read of its own.
 */
export function sharedRead<T>(
  read: () => Promise<T>,
  version: () => number = () => 0,
): () => Promise<T> {
  let running: { version: number } | undefined;
  let waiting: { promise: Promise<T>; resolve: (answer: Promise<T>) => void } | undefined;
  const start = (): Promise<T> => {
    const turn = { version: version() };
    running = turn;
    const answer = (async () => read())();
    waiting?.resolve(answer);
    waiting = undefined;
    const ended = () => {
      if (running !== turn) return;
      running = undefined;
      if (waiting) void start();
    };
    answer.then(ended, ended);
    return answer;
  };
  return () => {
    if (!running || running.version !== version()) return start();
    if (!waiting) {
      let resolve: (answer: Promise<T>) => void = () => {};
      const promise = new Promise<T>((done) => {
        resolve = done;
      });
      waiting = { promise, resolve };
    }
    return waiting.promise;
  };
}
