// The local calendar day, the unit the whole page turns over on.

/** YYYY-MM-DD in the server's time zone. */
export function localDay(date: Date): string {
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

/** Local midnight of a YYYY-MM-DD day. */
export function dayDate(day: string): Date {
  const [year, month, date] = day.split("-").map(Number);
  return new Date(year ?? 0, (month ?? 1) - 1, date ?? 1);
}

/** The day `delta` days away from a YYYY-MM-DD day. */
export function shiftDay(day: string, delta: number): string {
  const date = dayDate(day);
  date.setDate(date.getDate() + delta);
  return localDay(date);
}
