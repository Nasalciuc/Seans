/**
 * One at a time, in all tabs of the site. In a browser without locks the work begins at once,
 * and only the order inside each tab is kept.
 */
export const alone = <T>(name: string, work: () => Promise<T>): Promise<T> =>
  'locks' in navigator ? navigator.locks.request(`seans.${name}`, work) : work();
