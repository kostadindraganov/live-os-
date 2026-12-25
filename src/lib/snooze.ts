export const MAX_SNOOZE_MS = 30 * 24 * 60 * 60 * 1000;

/** 9 in the morning in Sofia, so many days from today. Two tries are enough around a change of the clock. */
export function morning(now: number, days: number): number {
  const day = new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Sofia" }).format(now + days * 86_400_000);
  return morningOf(day);
}
export function morningOf(day: string): number {
  const hour = (t: number) => Number(new Intl.DateTimeFormat("en-GB", { timeZone: "Europe/Sofia", hour: "2-digit", hourCycle: "h23" }).format(t));
  const guess = Date.parse(`${day}T07:00:00Z`);
  return guess + (9 - hour(guess)) * 3_600_000;
}
