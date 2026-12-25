/** A value of its own, such as 41, 21:30 or 24/20, is set in JetBrains Mono. A phrase with a number in it is prose: all of it in Sofia Sans. */
export function Num({ children }: { children: string }) {
  return <span className={/\p{L}/u.test(children) ? "tabular-nums" : "num"}>{children}</span>;
}
