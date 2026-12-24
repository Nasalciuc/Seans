/**
 * localStorage that never throws: it can be full, or blocked. What it refuses is kept in memory,
 * for as long as the page is open.
 */
const refused = new Map<string, string>();

function attempt<T>(work: () => T, otherwise: T): T {
  try {
    return work();
  } catch {
    return otherwise;
  }
}

export function storedKeys(): string[] {
  const kept = attempt(
    () => Array.from({ length: localStorage.length }, (_, i) => localStorage.key(i) ?? ''),
    [],
  );
  return [...kept, ...refused.keys()];
}

export const readStored = (key: string): string | null =>
  refused.get(key) ?? attempt(() => localStorage.getItem(key), null);

export function store(key: string, value: string): void {
  const isKept = attempt(() => {
    localStorage.setItem(key, value);
    return true;
  }, false);
  if (!isKept) refused.set(key, value);
}

export function removeStored(key: string): void {
  refused.delete(key);
  attempt(() => localStorage.removeItem(key), undefined);
}

/** False if something will be gone when the page is closed. */
export const isEverythingKept = (): boolean => refused.size === 0;
