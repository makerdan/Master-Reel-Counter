export class SessionUnconfirmedError extends Error {
  constructor() {
    super("Your browser session could not be confirmed by the app server.");
    this.name = "SessionUnconfirmedError";
  }
}

// Fetch supports cancellation; Clerk's public session.touch does not. Race both
// against a deadline and cancellation so a late SDK completion cannot dispatch
// an account request or authorize an obsolete identity.
export async function withAuthDeadline<T>(
  operation: (signal: AbortSignal) => Promise<T>,
  parent: AbortSignal,
  timeoutMs: number,
): Promise<T> {
  const controller = new AbortController();
  const abort = () => controller.abort();
  parent.addEventListener("abort", abort, { once: true });
  if (parent.aborted) abort();
  const timer = window.setTimeout(abort, timeoutMs);
  let onAbort: () => void = () => {};
  try {
    return await Promise.race([
      new Promise<never>((_, reject) => {
        onAbort = () => reject(new DOMException("Account check interrupted", "AbortError"));
        controller.signal.addEventListener("abort", onAbort, { once: true });
        if (controller.signal.aborted) onAbort();
      }),
      Promise.resolve().then(() => {
        controller.signal.throwIfAborted();
        return operation(controller.signal);
      }),
    ]);
  } finally {
    window.clearTimeout(timer);
    parent.removeEventListener("abort", abort);
    controller.signal.removeEventListener("abort", onAbort);
  }
}
