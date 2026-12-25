import type { StalledTask } from "@/lib/briefing";
import { ageText } from "@/lib/state";
import { ProblemActions } from "./problem-actions";

const clock = new Intl.DateTimeFormat("bg-BG", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", timeZone: "Europe/Sofia" });

export function Task({ item, now }: { item: StalledTask; now: number }) {
  const detail = `${item.owner ?? "Не е посочен отговорник"}${item.waitingFor ? ` чака ${item.waitingFor}` : item.state === "waiting" ? " · не е посочено кого чака" : " · в работа"}`;
  return (
    <li className="py-4 wrap-anywhere" data-stalled={item.id}>
      <h3 className="text-lg leading-tight font-bold">{item.id} · {item.title}</h3>
      <p className="mt-1">{detail}</p>
      <p className="mt-1 text-soft tabular-nums">Последно движение {ageText(item.since, now)} · <time dateTime={item.since}>{clock.format(Date.parse(item.since))}</time></p>
      <ProblemActions kind="task" id={item.id} label={item.title} row />
    </li>
  );
}
