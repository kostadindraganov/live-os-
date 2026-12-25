import type { ReactNode } from "react";

// React escapes every value. Only headings, emphasis and code have structure;
// links and images keep their labels, never a remote target or an HTML node.
function inline(line: string) {
  const parts: ReactNode[] = [];
  let cursor = 0;
  const tokens = /\*\*([^*\n]{1,512})\*\*|`([^`\n]{1,512})`|!?\[([^\]\n]{0,256})\]\([^()\n]{1,2048}\)/g;
  for (const match of line.matchAll(tokens)) {
    parts.push(line.slice(cursor, match.index));
    if (match[1]) parts.push(<strong key={match.index}>{match[1]}</strong>);
    else if (match[2]) parts.push(<code key={match.index}>{match[2]}</code>);
    else parts.push(match[3]);
    cursor = match.index + match[0].length;
  }
  parts.push(line.slice(cursor));
  return parts;
}

export function Answer({ text }: { text: string }) {
  return text.split(/\r?\n/).map((line, i) => {
    const heading = /^#{1,6}\s+(.+)$/.exec(line);
    return heading ? <h3 className="font-bold" key={i}>{inline(heading[1]!)}</h3>
      : <div key={i}>{line ? inline(line) : <br />}</div>;
  });
}
