// Prend la place de `localStorage` : une page montrée à un visiteur ne laisse rien dans son navigateur.
const m = new Map<string, string>();
export const localStorage = { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), removeItem: (k: string) => void m.delete(k), clear: () => m.clear() };
