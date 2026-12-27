import { bgNumber } from "@/lib/numbers";
import type { ReactNode } from "react";
import type { NodeView } from "@/lib/contract";
import { metricText } from "@/lib/observation";
import { ageText, isStale, MAX_CLOCK_SKEW_MS } from "@/lib/state";

const count = (n?: number) => n === undefined ? undefined : bgNumber.format(n);
const price = (n?: number) => n === undefined ? undefined : `${bgNumber.format(n)} USD`;
const reasons = {
  denied: "Archestra отказа достъп", unreachable: "няма отговор от Archestra", unreadable: "липсва очакваното поле в отговора",
  partial: "отчетът е с ограничен обхват", ambiguous: "няма еднозначна връзка с един агент",
  unattributed: "Archestra не връща отделен отчет за този агент. Общият разход на клиента не се разпределя",
  own: "дневникът включва само действията на събирача", unknown: "обхватът на дневника не е потвърден",
};
const missing = (why: string) => <span className="font-normal text-soft">Не се чете — {why}.</span>;
const row = (name: string, value?: ReactNode) => <div className="flex flex-wrap justify-between gap-x-3 border-b border-edge py-2 last:border-0">
  <dt className="text-soft">{name}</dt><dd className="min-w-0 font-semibold tabular-nums wrap-anywhere">{typeof value === "number" ? metricText(String(value)) : value ?? missing("липсва в отчета")}</dd>
</div>;

/** Inventory is evidence of configuration, not activity. A log page and a daily total are distinct measurements. */
export function CodingFacts({ node, now }: { node: NodeView; now: number }) {
  const fresh = node.observedAt && !isStale(node.observedAt, now);
  const day = fresh ? node.codingDay : undefined;
  const log = fresh ? node.codingLog : undefined;
  const at = node.codingAccess && Date.parse(node.codingAccess.at);
  const access = at && at <= now + MAX_CLOCK_SKEW_MS && now - at <= 600_000 ? node.codingAccess : undefined;
  const noAccess = node.gatewayAmbiguous ? reasons.ambiguous : !node.gatewayName ? "няма отделен gateway в данните" :
    node.codingAccess ? "проверката на правата е остаряла" : "няма получена проверка за този gateway";
  const skills = access?.skillsGap ? undefined : access?.skillsCount ?? access?.skills?.length;
  const different = access?.toolsCount !== undefined && node.toolsCount !== undefined && node.toolsCount !== access.toolsCount;
  const logGap = node.codingLogGap && reasons[node.codingLogGap];
  const dayGap = !fresh ? "данните са остарели" : node.codingDayGap ? reasons[node.codingDayGap] : "няма индивидуален отчет от Archestra";
  return <section className="mt-4" data-testid="coding-facts">
    <h3 className="text-xl font-bold">През Archestra</h3>
    <dl className="mt-2 rounded-xl bg-hollow px-3 py-1" data-testid="gateway-inventory">
      {row("Машина", node.machine ?? missing("липсва еднозначна машина в профила"))}
      {row("Тип", node.codingType && node.codingType !== "Други" ? node.codingType : missing("няма зададен тип"))}
      {row("MCP gateway", node.gatewayName ?? missing(noAccess))}
      {different ? <>
        {row("Инструменти · списък", node.toolsCount)}
        {row("Инструменти · детайл", access.toolsCount)}
      </> : row("Инструменти", access?.toolsGap ? missing("броят не съвпада с получените инструменти") :
        node.toolsCount ?? access?.toolsCount ?? missing("няма брой в профила на Archestra"))}
      {node.profileToolsCount !== undefined && row("Инструменти в профила", node.profileToolsCount)}
      {row("Зададени скилове", skills ?? missing(access?.skillsGap ? reasons[access.skillsGap] : access ? reasons.unreadable : noAccess))}
    </dl>
    {different && <p className="mt-2 text-soft">Двата прочита на Archestra се различават. Точният брой не е потвърден.</p>}
    {node.machine && <p className="mt-2 text-soft">Непотвърден произход · {node.machineByFactory ? "по конфигурацията на kokimoto-SF" : "по етикет на машината"}.</p>}
    {access?.allSkills && <p className="mt-2 text-soft">Автоматичният достъп е включен. Броят по-горе е само за изрично зададени скилове.</p>}
    <dl>
      {!!access?.skills?.length && row("Скилове", access.skills.join(", "))}
      {access && row("MCP сървъри", access.mcp?.join(", ") || (access.mcp?.length === 0 ? "Няма свързани" :
        missing(access.mcpGap && access.mcpGap !== "partial" ? reasons[access.mcpGap] : "няма съвпадение в каталога")))}
    </dl>
    {access && <p className="text-sm text-soft">Проверка {ageText(access.at, now)}{access.mcp?.length && access.mcpGap === "partial" ? " · частичен списък на MCP сървърите" : ""}</p>}

    <h3 className="mt-4 text-lg font-bold">Работа и грешки</h3>
    <dl>
      {row("Последна активност през Archestra", node.lastUsedAt ? ageText(node.lastUsedAt, now) : missing("няма запис за ползване"))}
      {row("Повикване или сесия", node.lastWorkAt ? ageText(node.lastWorkAt, now) :
        logGap ? missing(logGap) : "Няма потвърден запис")}
      {log && row("Видими MCP извиквания", log.calls)}
      {log && row("Потвърдени MCP грешки", log.failed)}
      {!!log?.unclear && row("Без известен резултат", log.unclear)}
    </dl>
    <p className="mt-1 text-soft">{log && "Само сред последните 100 записа в дневника. "}Последната активност може да е служебна.</p>
    {logGap && node.lastWorkAt && <p className="text-soft">Дневникът е непълен — {logGap}.</p>}

    <h3 className="mt-4 text-lg font-bold">Работа и разход · 24 ч</h3>
    {day && Object.values(day).some((n) => n !== undefined) ? <dl>
      {row("MCP извиквания", count(day.toolCalls))}{row("Сесии", count(day.sessions))}
      {day.requests !== undefined && row("Заявки към модел", count(day.requests))}{row("Грешки на модела", count(day.failedRequests))}
      {row("Токени", count(day.totalTokens))}{row("Платено по API", price(day.billedCost))}
      {row("Абонамент · ≈ по API цени", price(day.subscriptionCost))}
    </dl> : <p className="mt-1">{missing(dayGap)}</p>}
    <h3 className="mt-4 text-lg font-bold">Локално</h3>
    <p className="mt-1">{missing("Archestra не отчита локалните скилове, MCP настройки и разходи на CLI")}</p>
  </section>;
}
