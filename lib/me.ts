// Who this phone belongs to in the game, from the server: the role, and whether a hunted person was
// caught. Comes with the login reply and again in a "me" message whenever it changes.
export type Role = "hunter" | "hunted" | "crew";
export type Me = { id: number; username: string; displayName: string; role: Role; caughtAt: number | null };

export const ROLE_LABELS: Record<Role, string> = { hunter: "Jäger", hunted: "Gejagt", crew: "Crew" };

let current: Me | null = null;
let listeners: ((me: Me | null) => void)[] = [];

export function parseMe(value: unknown): Me | null {
  if (!value || typeof value !== "object") return null;
  const v = value as Record<string, unknown>;
  if (typeof v.id !== "number" || typeof v.username !== "string") return null;
  const role: Role = v.role === "hunter" || v.role === "hunted" ? v.role : "crew";
  return {
    id: v.id,
    username: v.username,
    displayName: typeof v.displayName === "string" && v.displayName ? v.displayName : v.username,
    role,
    caughtAt: typeof v.caughtAt === "number" ? v.caughtAt : null,
  };
}

export function setMe(value: unknown) {
  const me = parseMe(value);
  if (!me) return;
  current = me;
  listeners.forEach((listener) => listener(me));
}

export function getMe(): Me | null {
  return current;
}

export function clearMe() {
  current = null;
  listeners.forEach((listener) => listener(null));
}

export function onMe(listener: (me: Me | null) => void): () => void {
  listeners.push(listener);
  return () => {
    listeners = listeners.filter((l) => l !== listener);
  };
}
