// The last position this phone sent, for the status screen: when, how exact, and how.
export type SentFix = { at: number; accuracy: number | null; via: "live" | "background" | "push" };

let last: SentFix | null = null;
let listeners: ((fix: SentFix) => void)[] = [];

export function noteSent(accuracy: number | null | undefined, via: SentFix["via"]) {
  last = { at: Date.now(), accuracy: typeof accuracy === "number" ? accuracy : null, via };
  listeners.forEach((listener) => listener(last!));
}

export function lastSent(): SentFix | null {
  return last;
}

export function onSent(listener: (fix: SentFix) => void): () => void {
  listeners.push(listener);
  return () => {
    listeners = listeners.filter((l) => l !== listener);
  };
}
