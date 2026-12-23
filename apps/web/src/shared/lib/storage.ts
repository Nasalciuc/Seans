/** What the browser refused to keep. It lives here for as long as the page is open. */
const refused = new Map<string, unknown>();

/** localStorage that never throws: it can be full, blocked or full of someone else's data. */
export function readStored<T>(key: string, fallback: T): T {
  if (refused.has(key)) return refused.get(key) as T;
  try {
    const raw = localStorage.getItem(key);
    return raw === null ? fallback : (JSON.parse(raw) as T);
  } catch {
    return fallback;
  }
}

export function writeStored(key: string, value: unknown): void {
  try {
    localStorage.setItem(key, JSON.stringify(value));
    refused.delete(key);
  } catch {
    refused.set(key, value);
  }
}

/** False if it will be gone when the page is closed. */
export const outlivesPage = (key: string): boolean => !refused.has(key);
