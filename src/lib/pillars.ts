export const PILLAR_IDS = [
  "archestra", "brain", "ninerouter", "register", "corpus", "omnigraph", "baalda", "trueforge",
  "nod", "openmausbot", "ops-scripts", "coolify", "proxmox", "vault",
] as const;
export type PillarId = (typeof PILLAR_IDS)[number];

/** Discovery and gateway labels cannot change this boundary. The two operators stay on the map even when off. */
export const CORE_IDS = [
  "archestra", "brain", "ninerouter", "register", "corpus", "omnigraph", "nod", "openmausbot",
  "ops-scripts", "coolify", "proxmox", "baalda",
] as const satisfies readonly PillarId[];
export const isCore = (id: string) => (CORE_IDS as readonly string[]).includes(id);
export const isOperator = (id: string) => id === "nod" || id === "openmausbot";

/** Known systems have a permanent identity even before their first report. */
export const PILLARS: Record<PillarId, { label: string; about: string }> = {
  archestra: {
    label: "Archestra",
    about: "Ядрото на фабриката. Тук живеят агентите и през него минават всички MCP връзки.",
  },
  brain: { label: "Brain", about: "Паметта на фабриката. Пази правила и решения в Hindsight." },
  ninerouter: { label: "9Router", about: "Разпределя заявките към моделите и сменя модел, когато някой откаже." },
  register: { label: "Register", about: "Дневникът на задачите. Пази какво е започнато, свършено или спряно." },
  corpus: {
    label: "База DuckDB / Corpus",
    about: "Базата данни на фабриката. Тук са документите, статиите и книгите. Името ѝ е Corpus, а програмата е DuckDB.",
  },
  omnigraph: { label: "OmniGraph", about: "Карта на връзките между код, задачи и знания." },
  baalda: { label: "Baalda", about: "Общите бележки и табла. Пишеш ги ти, четат ги и агентите." },
  trueforge: { label: "TrueForge", about: "Работилница за агенти. Свързва се с Archestra през MCP." },
  nod: { label: "Nod", about: "Резервен оператор. Поема работата, ако Jarvis спре." },
  openmausbot: { label: "OpenMausBot", about: "Резервен оператор. Свързаните с него ботове са изброени отдолу." },
  "ops-scripts": { label: "ops-scripts", about: "Машината за скриптове. Върти проверките и таймерите без модели." },
  coolify: { label: "Coolify", about: "Пуска и обновява сайтовете и услугите в домашния сървър." },
  proxmox: { label: "Proxmox", about: "Двете физически машини amd и lenovoto, на които работи всичко." },
  vault: { label: "Сейф", about: "Хранилище за ключове. Без потвърдена категория се вижда само броят. Стойности не се показват." },
};

export const isPillar = (id: string): id is PillarId => Object.hasOwn(PILLARS, id);
