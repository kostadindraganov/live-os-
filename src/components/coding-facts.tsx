import type { NodeView } from "@/lib/contract";
import { ageText, isStale } from "@/lib/state";
import { useWeek } from "./agent-week";

const missing = "Не се чете";
const money = new Intl.NumberFormat("bg-BG", { maximumFractionDigits: 8 });
const price = (n?: number) => n === undefined ? missing : `${money.format(n)} USD`;
const list = (names?: string[]) => names ? names.join(", ") || "Няма разрешени" : missing;

/** A local inventory cannot be inferred from a gateway. Both kinds of coder get exactly the same detail. */
export function CodingFacts({ node, now }: { node: NodeView; now: number }) {
  const fresh = node.observedAt && !isStale(node.observedAt, now);
  const day = fresh ? node.codingDay : undefined;
  const at = node.codingAccess && Date.parse(node.codingAccess.at);
  const access = at && now >= at && now - at <= 600_000 ? node.codingAccess : undefined;
  const week = useWeek()?.agents.find((a) => a.nodeId === node.id);
  const row = (name: string, value?: string | number | null) => <div className="flex flex-wrap justify-between gap-x-3 border-b border-edge py-2 last:border-0">
    <dt className="text-soft">{name}</dt><dd className="min-w-0 font-semibold tabular-nums wrap-anywhere">{value ?? missing}</dd>
  </div>;
  return <section className="mt-4" data-testid="coding-facts">
    <h3 className="text-xl font-bold wrap-anywhere">Машина: {node.machine ?? missing}</h3>
    <p className="text-soft">Непотвърден произход</p>
    <h3 className="mt-4 text-lg font-bold">Работа и грешки</h3>
    <dl>
      {row("Повикване или сесия", node.lastWorkAt && ageText(node.lastWorkAt, now))}
      {row("MCP извиквания · 24 ч", day?.toolCalls)}
      {row("Сесии · 24 ч", day?.sessions)}
      {row("Грешки на модела · 24 ч", day?.failedRequests)}
      {row("Задачи · 7 дни", week?.tasks)}
    </dl>
    <h3 className="mt-4 text-lg font-bold">Разход · 24 ч</h3>
    <p className="text-soft">Само измереното през Archestra.</p>
    <dl>{row("Токени", day?.totalTokens)}{row("Платено по API", price(day?.billedCost))}
      {row("Абонамент · ≈ по API цени", price(day?.subscriptionCost))}</dl>
    <h3 className="mt-4 text-lg font-bold">Скилове и MCP</h3>
    <div className="mt-2 rounded-xl bg-hollow p-3">
      <h4 className="font-bold">Локално</h4>
      <dl>{row("Скилове")}{row("MCP сървъри")}</dl>
      <h4 className="mt-3 font-bold">През Archestra</h4>
      {access && <p className="text-soft">Проверка {ageText(access.at, now)}</p>}
      <dl>{row("Скилове", access?.allSkills ? "Всички достъпни за gateway" : list(access?.skills))}
        {row("MCP сървъри", list(access?.mcp))}</dl>
    </div>
  </section>;
}
