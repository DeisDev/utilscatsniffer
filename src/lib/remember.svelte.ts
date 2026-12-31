/** Passwords are never written down. */
export function write(key: string, value: unknown) {
  localStorage.setItem(key, JSON.stringify(value, (name, part) => (name === 'password' ? undefined : part)));
}

export function read<T extends object>(key: string): Partial<T> {
  try {
    return JSON.parse(localStorage.getItem(key) ?? '{}');
  } catch {
    localStorage.removeItem(key);
    return {};
  }
}

/** Keeps a component's settings for the next visit. Call it before effects that use them. */
export function remember<T extends object>(key: string, get: () => T, set: (saved: Partial<T>) => void) {
  let restored = false;
  $effect(() => {
    if (!restored) {
      restored = true;
      set(read<T>(key));
    }
    const value = $state.snapshot(get());
    const timer = setTimeout(() => write(key, value), 300);
    return () => clearTimeout(timer);
  });
}
