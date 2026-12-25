/** Digits in JetBrains Mono, words in Sofia Sans, so changing numbers never shift the text. */
export function Num({ children }: { children: string }) {
  return children.split(/(\d+(?:[:.]\d+)*)/).map((part, i) => (i % 2 ? <span key={i} className="num">{part}</span> : part));
}
