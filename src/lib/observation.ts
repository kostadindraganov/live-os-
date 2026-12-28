import type { NodeView, PowerGap } from "./contract";
import { ageText, codingIdle, isStale } from "./state";

const gaps: Record<PowerGap, string> = {
  source: "Няма текущ списък с машини от Proxmox.",
  link: "Връзката с Archestra не е потвърдена в този цикъл.",
  name: "Няма машина с точно съвпадащо име. Провери съпоставянето.",
  binding: "Зададената машина липсва в текущия списък. Не е избрана друга по име.",
  ambiguous: "Няма еднозначно съвпадение с една машина.",
  host: "Не е потвърдено, че хостът на машината е онлайн.",
  state: "Машината е намерена, но няма ясно състояние включена или изключена.",
  confirm_stop: "Една проба сочи спиране. Чакаме втора поредна проба.",
  confirm_start: "Една проба сочи пускане. Чакаме втора поредна проба.",
};

/** An old observation cannot diagnose today's cause, even if the catalogue still lists the client. */
export function unknownReason(node: NodeView, now: number): string {
  if (!node.observedAt) return "Още няма данни от тази система.";
  if (isStale(node.observedAt, now)) return `Данните за състоянието са остарели. Последна проверка ${ageText(node.observedAt, now)}.`;
  if (node.power === "unknown") return `Proxmox не потвърждава състоянието на машината. ${node.powerGap ? gaps[node.powerGap] : "Регистрацията в Archestra не доказва, че работи."}`;
  if (node.kind === "script" && !node.lastUsedAt) return "Още няма завършено пускане, затова не знаем дали работи.";
  if (node.answerCheck) return "Няма потвърден скорошен отговор. Наличието в каталога не е проверка.";
  if (codingIdle(node, now)) return "В покой през Archestra: няма отчетена работа през последните 5 минути. Това не проверява процеса на машината.";
  if (node.factory && node.catalogOnly) return "Няма потвърдена работа през последните 5 минути. Регистрацията сама по себе си не е активност.";
  return "Има скорошна проверка, но състоянието не е потвърдено.";
}

export function measurementNote(node: NodeView) {
  if (node.kind === "mcp") return "Състоянието е на MCP сървъра, не на ресурсите, които той управлява.";
  if (node.id === "ninerouter") return "Връзката с 9Router не потвърждава, че всеки доставчик или модел отговаря.";
  if (node.kind === "client" && (node.id === "client/qm" || node.label.trim().toUpperCase() === "QM"))
    return "Това е клиентът на Archestra. Пробата на модела QM в 9Router не проверява тази машина или достъпа ѝ до инструменти.";
  if (node.id === "ops-scripts") return "Статусът показва дали събирачът работи. Скриптовете и архивите имат собствени проверки.";
  if (node.id === "brain") return "Отговорът за документите не потвърждава достъп до списъка с банки.";
  if (node.id === "register") return "Достъпът до списъка с бази не доказва, че се четат таблиците във всяка база.";
  if (node.id === "corpus") return "Таблиците и колекциите се проверяват отделно.";
  if (node.id === "coolify") return "Coolify се брои като една услуга. Записите за сигурност, работещите ресурси и достъпът до томовете се проверяват отделно.";
  if (node.kind === "agent" && node.stats?.some(s => s.label === "Сесии за 24 часа"))
    return "За едни и същи 24 часа Archestra отчита сесиите отделно от заявките. Нула сесии не означава нула заявки, грешки или разход.";
}

/** Coolify separates rows still awaiting review from security alerts and actual failed resources. */
export function issueLabel(node: NodeView) {
  if (node.id !== "coolify") return "Дребни грешки";
  return node.stats?.some(s => ["Сигурност · записи с проблем", "Сигурност · записи с предупреждение"].includes(s.label))
    ? "За проверка и неясни записи · общо" : "Непълни справки";
}

/** Keep exact precision, including trailing currency zeroes. Do not reinterpret times, versions or free text. */
export function metricText(value: string) {
  const parts = value.match(/^(\$?)(0|[1-9]\d{0,15})(?:\.(\d+))?$/);
  if (!parts) return value;
  const [, prefix, integer, fraction] = parts;
  return `${prefix}${integer!.replace(/\B(?=(\d{3})+(?!\d))/g, "\u00a0")}${fraction ? `,${fraction}` : ""}`;
}
