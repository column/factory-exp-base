// Brief durations, for server and client components alike: no imports.

export const time = (iso: string) => (iso ? Date.parse(iso) : 0);

// ago says how long ago t was, briefly: 40s, 3m, 2h, 5d.
export function ago(t: Date | string, now: Date): string {
  return span(now.getTime() - (typeof t === 'string' ? time(t) : t.getTime()));
}

// span says how long ms is, briefly.
export function span(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 60) return `${s}s`;
  const m = Math.round(s / 60);
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60);
  if (h < 48) return m % 60 && h < 10 ? `${h}h ${m % 60}m` : `${h}h`;
  return `${Math.floor(h / 24)}d`;
}
