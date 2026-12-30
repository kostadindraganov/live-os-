import type { ActionEvent, FeedItem, NodeKind, Sight, SourceLink, SourceNode } from "@/lib/contract";

/**
 * SAMPLE DATA. Not a measurement of anything. The interface shows a permanent
 * "Примерни данни" notice whenever this file is the source. It covers every
 * state on purpose: working, busy, stopped, stale and never connected.
 */
const MINUTE = 60_000;

export function mockSnapshot(now = Date.now()) {
  const at = (agoMs: number) => new Date(now - agoMs).toISOString();
  const fresh = at(8_000);

  const node = (id: string, parentId: string | null, kind: NodeKind, label: string, extra: Partial<SourceNode> = {}) => ({
    id, parentId, kind, label, state: "ok" as const, observedAt: fresh, ...extra,
  });
  const under = (parent: string, kind: NodeKind, items: [label: string, extra?: Partial<SourceNode>][]) =>
    items.map(([label, extra]) =>
      node(`${parent}/${kind}/${label.toLowerCase().replace(/[^a-z0-9]+/g, "-")}`, parent, kind, label, extra),
    );

  const nodes = [
    node("archestra", null, "system", "Archestra", { active: true }),
    ...under("archestra", "agent", [
      ["DevOps Agent", { active: true, about: "Прави промените по системата.", scope: "org", toolsCount: 24, lastUsedAt: at(2 * MINUTE) }],
      ["Researcher", { state: "blocked", blockedReason: "Липсва достъп до инструмента за търсене. Чака решение от теб.", problemSince: at(41 * MINUTE), scope: "org", toolsCount: 18, lastUsedAt: at(41 * MINUTE) }],
      ["Audit Agent", { about: "Проверява кой харчи излишно.", scope: "org", toolsCount: 16, lastUsedAt: at(6 * 60 * MINUTE) }],
      ["UI-Designer", { about: "Рисува и проверява екрани.", scope: "org", toolsCount: 19, lastUsedAt: at(27 * MINUTE) }],
      ["My Assistant", { scope: "org", toolsCount: 21, lastUsedAt: at(12 * MINUTE) }],
      ["Ops Watcher", { issues: 2, scope: "org", toolsCount: 12, lastUsedAt: at(4 * MINUTE) }],
    ]),
    ...under("archestra", "mcp", [
      ["GitHub", { toolsCount: 41, scope: "org", lastUsedAt: at(3 * MINUTE) }],
      ["Kaneo", { toolsCount: 26, scope: "org", lastUsedAt: at(1 * MINUTE), active: true }],
      ["Notify", { toolsCount: 4, scope: "org", lastUsedAt: at(9 * MINUTE) }],
      ["Karakeep", { toolsCount: 11, scope: "org", lastUsedAt: at(95 * MINUTE) }],
      ["Hindsight", { toolsCount: 9, scope: "org", lastUsedAt: at(1 * MINUTE), active: true }],
      ["OmniGraph", { toolsCount: 14, scope: "org", lastUsedAt: at(33 * MINUTE) }],
      ["Corpus", { toolsCount: 7, scope: "org", lastUsedAt: at(64 * MINUTE) }],
      ["Baalda", { toolsCount: 12, scope: "org", lastUsedAt: at(16 * MINUTE) }],
      ["TrueForge", { toolsCount: 18, scope: "org" }],
      ["Miniflux", { toolsCount: 44, scope: "org", lastUsedAt: at(200 * MINUTE) }],
      ["Coolify", { toolsCount: 38, scope: "team", lastUsedAt: at(50 * MINUTE) }],
      ["Proxmox", { toolsCount: 29, scope: "team", lastUsedAt: at(75 * MINUTE) }],
      ["NocoDB", { toolsCount: 23, scope: "org", lastUsedAt: at(5 * MINUTE) }],
      ["Firecrawl", { toolsCount: 8, scope: "org", lastUsedAt: at(11 * MINUTE) }],
      ["Playwright", { toolsCount: 21, scope: "org" }],
      ["Cloudflare", { toolsCount: 33, scope: "team" }],
      ["Gmail", { toolsCount: 10, scope: "personal", lastUsedAt: at(130 * MINUTE) }],
      ["Context7", { toolsCount: 2, scope: "org" }],
      ["Vercel", { toolsCount: 15, scope: "personal" }],
      ["Archestra admin", { toolsCount: 36, scope: "personal" }],
    ]),
    ...under("archestra", "skill", [
      ["code-review", { about: "Как се преглежда код, преди да се слее.", scope: "org", lastUsedAt: at(18 * MINUTE) }],
      ["ui-design", { about: "Правила за чист и четим екран.", scope: "org", lastUsedAt: at(55 * MINUTE) }],
      ["design-review", { about: "Въпроси, на които екранът трябва да отговори.", scope: "org" }],
      ["a11y-and-resilience", { about: "Достъпност и работа при грешки.", scope: "org" }],
      ["diagnosing-bugs", { about: "Стъпки за намиране на причината, не на симптома.", scope: "team" }],
    ]),
    node("brain", null, "system", "Brain", { active: true }),
    ...under("brain", "store", [["Hindsight", { lastUsedAt: at(2 * MINUTE) }], ["brain_queue", { issues: 3 }]]),
    node("ninerouter", null, "system", "9Router", { active: true }),
    ...under("ninerouter", "model", [["Free combo", { active: true }], ["Workers combo"], ["Brain combo"], ["Voyage"]]),
    node("register", null, "system", "Register"),
    ...under("register", "store", [["tasks", { lastUsedAt: at(5 * MINUTE) }]]),
    node("corpus", null, "system", "База DuckDB / Corpus", { observedAt: at(14 * MINUTE) }),
    node("omnigraph", null, "system", "OmniGraph"),
    ...under("omnigraph", "store", [["engineering"], ["agent-work"], ["brain"], ["archive"]]),
    node("baalda", null, "system", "Baalda", { lastUsedAt: at(16 * MINUTE) }),
    node("baalda/store/notes", "baalda", "store", "Общи бележки"),
    node("baalda/store/dashboards", "baalda", "store", "Табла"),
    node("openmausbot", null, "system", "OpenMausBot"),
    ...under("openmausbot", "bot", [["BOSS"], ["DevOps"]]),
    node("ops-scripts", null, "system", "ops-scripts", { active: true }),
    ...under("ops-scripts", "script", [
      ["backup-check", { lastUsedAt: at(38 * MINUTE), exitCode: 0, nextRunAt: at(-22 * MINUTE), about: "Проверява дали последното копие се отваря." }],
      ["quota-check", { lastUsedAt: at(8 * MINUTE), active: true, exitCode: 0, nextRunAt: at(-7 * MINUTE) }],
      ["disk-check", { lastUsedAt: at(25 * MINUTE), exitCode: 10, issues: 1, nextRunAt: at(-35 * MINUTE), about: "Последната проверка откри проблем (код 10)." }],
      ["release-check", { state: "blocked", blockedReason: "Скриптът спря с код 21 при последното пускане.", problemSince: at(3 * 60 * MINUTE), lastUsedAt: at(3 * 60 * MINUTE), exitCode: 21, nextRunAt: at(-21 * 60 * MINUTE) }],
    ]),
    node("coolify", null, "system", "Coolify"),
    ...under("coolify", "service", [["Kaneo"], ["Miniflux"], ["Karakeep", { state: "stopped" }]]),
    node("proxmox", null, "system", "Proxmox", { stats: [{ label: "Машини", value: "2" }, ...boxes(24, 20)] }),
    ...under("proxmox", "host", [["amd", { stats: boxes(15, 12) }], ["lenovoto", { stats: boxes(9, 8) }]]),
    // Not a known pillar: shows how a newly discovered system lands on the map by itself.
    node("jarvis", null, "client", "Jarvis", { active: true, about: "Главният оператор. Работи в Muse." }),
    node("client/qm", null, "client", "QM", { about: "QM агентът на отделна машина." }),
  ];

  const links: SourceLink[] = [
    { from: "jarvis", to: "archestra", active: true },
    { from: "openmausbot", to: "archestra", active: false },
    { from: "ops-scripts", to: "archestra", active: true },
    { from: "archestra", to: "brain", active: true },
    { from: "archestra", to: "register", active: false },
    { from: "archestra", to: "corpus", active: false },
    { from: "archestra", to: "omnigraph", active: false },
    { from: "archestra", to: "baalda", active: false },
    { from: "archestra", to: "coolify", active: false },
    { from: "coolify", to: "proxmox", active: false },
  ];

  // One part is refused on purpose: the screen must show how a missing permission looks.
  const sights: Sight[] = [
    { id: "skills", state: "ok", readAt: fresh }, { id: "actions", state: "ok", scope: "admin", readAt: fresh }, { id: "guardrails", state: "ok", scope: "admin", readAt: fresh },
    { id: "limits", state: "ok", readAt: fresh, facts: [{ label: "Лимити", value: "4" }, { label: "Достигнати лимити", value: "0" }] },
    { id: "usage", state: "denied" },
  ];
  const agent = (name: string) => ({ who: name, nodeId: `archestra/agent/${name.toLowerCase().replace(/[^a-z0-9]+/g, "-")}` });
  const events: ActionEvent[] = [
    { id: "consult/1", from: "guardrails", at: at(6 * MINUTE), ...agent("DevOps Agent"), what: "Проверка от delete-guard", result: "blocked", why: "Правилата спряха действието." },
    { id: "yell/1", from: "guardrails", at: at(41 * MINUTE), ...agent("Researcher"), what: "Каза, че правилата му пречат да си свърши работата", result: "suspicious", why: "Нямам достъп до търсенето." },
    { id: "call/1", from: "actions", at: at(1 * MINUTE), ...agent("My Assistant"), what: "Ползва list_tasks от Kaneo", result: "allowed" },
    { id: "call/2", from: "actions", at: at(3 * MINUTE), ...agent("DevOps Agent"), what: "Ползва get_file_contents от GitHub", result: "allowed" },
    { id: "call/3", from: "actions", at: at(11 * MINUTE), ...agent("Ops Watcher"), what: "Ползва list_containers от Proxmox", result: "failed", why: "Инструментът върна грешка. Подробностите са в Archestra." },
  ];
  const ahead = (days: number) => new Date(now + days * 24 * 60 * MINUTE + MINUTE).toISOString();
  const checked = { checkedAt: at(40 * MINUTE), source: "Примерна проверка" };
  // One kind is left out on purpose: the panel must show how a missing check looks.
  const supplies = { file: "ok", rows: [
    { id: "bonus/sample", kind: "bonus", label: "Примерен бонус", expiresAt: ahead(8), left: 420, unit: "кредита", ...checked },
    { id: "credits/sample", kind: "credits", label: "Примерни кредити", left: 61_000, total: 100_000, unit: "кредита", ...checked },
    { id: "quota/one", kind: "quota", label: "Квота, акаунт 1", left: 12_000_000, total: 200_000_000, unit: "токена", tier: "free", ...checked },
    { id: "quota/two", kind: "quota", label: "Квота, акаунт 2", left: 151_000_000, total: 200_000_000, unit: "токена", tier: "free", ...checked, checkedAt: at(5 * 24 * 60 * MINUTE) },
    { id: "certificate/example.invalid", kind: "certificate", label: "example.invalid", renews: true, expiresAt: ahead(71), ...checked },
  ] };
  const qm = { file: "ok", rows: [{
    generated_at: at(40_000), qm_service: "active", control_service: "active", healthz: { ok: true },
    counts: { personas: 1, crons_enabled: 4, webhooks_enabled: 1, approvals_pending: 0, skills: 0 },
    runs: { running: 1, done_24h: 32 }, errors_24h: 0, spend_today_usd: 0.12,
    last_run_at: at(4 * MINUTE), errors: [],
  }] };
  return { version: 1 as const, generatedAt: new Date(now).toISOString(), nodes, links, sights, events, supplies, qm,
    backups: { machine: "ok", file: "ok", covered: ["brain", "register", "corpus", "baalda"], rows: [
      { nodeId: "brain", kind: "machine", at: at(19 * 60 * MINUTE), where: "Примерно хранилище", sizeBytes: 8_400_000_000, checkedAt: at(12 * MINUTE), source: "Примерна проверка" },
      { nodeId: "brain", kind: "file", at: at(20 * 60 * MINUTE), where: "Примерен NAS", sizeBytes: 640_000_000, checkedAt: at(12 * MINUTE), source: "Примерна проверка" },
      { nodeId: "brain", kind: "restore", testedAt: at(3 * 24 * 60 * MINUTE), ok: true, note: "Върнато на отделна машина.", source: "Примерна проверка" },
      { nodeId: "register", kind: "file", at: at(30 * 60 * MINUTE), where: "Примерен NAS", checkedAt: at(12 * MINUTE), source: "Примерна проверка" },
    ] },
    history: { since: at(7 * 24 * 60 * MINUTE), watched: ["archestra/agent/researcher", "coolify/service/kaneo"], turns: [
      { nodeId: "archestra/agent/researcher", what: "config", from: at(53 * MINUTE), at: at(52 * MINUTE) },
      { nodeId: "proxmox/host/amd", what: "restart", from: at(90 * MINUTE), at: at(90 * MINUTE), exact: true },
    ] } };
}

const boxes = (running: number, stopped: number) => [
  { label: "Контейнери работят", value: String(running) }, { label: "Контейнери спрени", value: String(stopped) },
];

export function mockFeed(now = Date.now()) {
  const at = (agoMinutes: number) => new Date(now - agoMinutes * MINUTE).toISOString();
  // The two documents refresh independently. Sample alerts follow their incident by one minute.
  const items: FeedItem[] = [
    { id: "a1", channel: "alerts", level: "blocked", title: "Researcher спря: няма достъп до търсенето", body: "Агентът поиска инструмент, който не му е даден.\nЗадачата чака. Нищо не е изтрито или загубено.", source: "Archestra", nodeId: "archestra/agent/researcher", occurredAt: at(40) },
    { id: "a2", channel: "alerts", level: "blocked", title: "release-check спря с код 21", body: "Проверката за нови версии не завърши.\nОстаналите скриптове работят.", source: "ops-scripts", nodeId: "ops-scripts/script/release-check", occurredAt: at(179) },
    { id: "a3", channel: "alerts", level: "attention", title: "Няма свежи данни от базата DuckDB / Corpus", body: "Последният отговор е отпреди 14 минути. Може да работи, но не знаем.", source: "ops-scripts", nodeId: "corpus", occurredAt: at(11) },
    { id: "r1", channel: "reports", level: "info", title: "Архивите са проверени", body: "Резултат: последното копие се отваря.\nПроверено: Brain, Register и Corpus.\nОстава: пълно възстановяване на тестова машина.", source: "ops-scripts", nodeId: "ops-scripts", occurredAt: at(38) },
    { id: "r2", channel: "reports", level: "info", title: "Дневен преглед на агентите", body: "Един агент е спрян, останалите работят.\nСледваща стъпка: решение за достъпа на Researcher.", source: "Audit Agent", nodeId: "archestra/agent/audit-agent", occurredAt: at(360) },
    { id: "s1", channel: "scripts", level: "blocked", title: "release check: има проблем", body: "Скриптът спря с код 21 при последното пускане.", source: "Събирач", nodeId: "ops-scripts/script/release-check", occurredAt: at(180) },
    { id: "s2", channel: "scripts", level: "info", transition: "recovered", title: "backup check: отново е наред", source: "Събирач", nodeId: "ops-scripts/script/backup-check", occurredAt: at(400) },
    { id: "d1", channel: "diagnostics", level: "blocked", title: "Researcher: има проблем", body: "Липсва достъп до инструмента за търсене. Чака решение от теб.", source: "Събирач", nodeId: "archestra/agent/researcher", occurredAt: at(41) },
    { id: "l1", channel: "learning", level: "info", title: "Дългите задачи губят отговора си", body: "Когато агент работи твърде дълго, връзката прекъсва преди отчета.\nЗатова резултатът се взима от историята, не от самата връзка.", source: "Jarvis", occurredAt: at(520) },
  ];
  return { version: 1 as const, generatedAt: new Date(now).toISOString(), items };
}
