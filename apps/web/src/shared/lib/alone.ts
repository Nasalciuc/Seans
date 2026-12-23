/** Who is next, in a browser without locks. */
const queues = new Map<string, Promise<unknown>>();

/**
 * One at a time, in the order in which they were asked for: in all tabs of the site, or in this
 * one if the browser has no locks.
 */
export function alone<T>(name: string, work: () => Promise<T>): Promise<T> {
  if ('locks' in navigator) return navigator.locks.request(`seans.${name}`, work);
  const result = (queues.get(name) ?? Promise.resolve()).then(work);
  queues.set(
    name,
    result.catch(() => undefined),
  );
  return result;
}
