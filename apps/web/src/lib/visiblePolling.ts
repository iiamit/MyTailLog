/** Poll only a foreground tab, never overlap requests, and back off after failures. */
export function startVisiblePolling(
  work: () => Promise<boolean | void>,
  intervalMs: number,
  page: Pick<Document, "hidden" | "addEventListener" | "removeEventListener"> = document,
) {
  let stopped = false;
  let running = false;
  let delay = intervalMs;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const clear = () => { clearTimeout(timer); timer = undefined; };
  const schedule = () => {
    if (!stopped && !page.hidden) timer = setTimeout(() => void tick(), delay);
  };
  async function tick() {
    if (stopped || page.hidden || running) return;
    running = true;
    try {
      delay = await work() === false ? Math.min(delay * 2, intervalMs * 8) : intervalMs;
    } catch {
      delay = Math.min(delay * 2, intervalMs * 8);
    } finally {
      running = false;
      schedule();
    }
  }
  const visibility = () => {
    clear();
    if (!page.hidden) { delay = intervalMs; void tick(); }
  };
  page.addEventListener("visibilitychange", visibility);
  schedule();
  return () => { stopped = true; clear(); page.removeEventListener("visibilitychange", visibility); };
}
