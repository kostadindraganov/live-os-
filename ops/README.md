# „Оправи“ · включване от Jarvis след ревю

Кодът не активира услуга. Пътят е `Live OS → /repairs → Kaneo`, после отделно `→ Jarvis → преглед`. Няма достъп до изпълнител, команди, одобрения или редактиране на задачи от relay-а. `--factory` не позволява `REPAIR_BOARD_URL`, автоматични рецепти, друг проект или работа без диспечер. Виж [договора на сайта](../docs/PROBLEMS.md).

## Преди старт

1. На ops-scripts проверете Node 24 (`/usr/bin/node`), свободен частен порт и **целия** прегледан checkout в `/opt/live-os`. `fd637eb` няма `ops/repair-board.mts`. Не копирайте един файл върху стария колектор. Преди смяна запазете текущата ревизия, настройките и състоянието (до две резервни копия). За SQLite ползвайте консистентен backup, не копие само на `.db` при работещ WAL. Не рестартирайте колектора или моста като част от тази инсталация.
2. Ограниченият шлюз е [kaneo-gateway.mts](kaneo-gateway.mts) на `127.0.0.1:8792` (unit `live-os-kaneo-gateway`, собствен потребител и база със създадените задачи). Той държи единствената upstream самоличност: Archestra MCP gateway само с `kaneo__create_task` + `kaneo__get_task`, отделен service account. Шлюзът налага: `board-key` **само** `POST /task/{project}` за Factory Ops и `GET /task/{id}` за създадените от него задачи, включително след преместването им; `verify-key` само `GET` на същите. POST приема само `title,description,status:backlog,priority`, без назначение, автоматизация или повторение; повторение със същия `Idempotency-Key` връща същата задача. Без списък, промяна, триене, чужд проект или автоматичен старт. Не заменяйте с общ ключ или потребителска сесия.
3. Проверете точния API корен и копирайте от вече известна задача шаблона за UI връзката. Поставете **буквално** `{id}` вместо идентификатора на задачата, не вместо проекта или номера. Формата е `/dashboard/workspace/<workspace>/project/<project>/task/{id}`. Проверени по [маршрутите на Kaneo v2.53.0](https://github.com/usekaneo/kaneo/blob/784f16fa3cf7535efecbfe4ed31d44e2f1a327f3/apps/api/src/task/index.ts#L292-L322), [създаването](https://github.com/usekaneo/kaneo/blob/784f16fa3cf7535efecbfe4ed31d44e2f1a327f3/apps/api/src/task/controllers/create-task.ts#L145-L174) и [връзките в UI](https://github.com/usekaneo/kaneo/blob/784f16fa3cf7535efecbfe4ed31d44e2f1a327f3/apps/web/src/components/home/week-strip.tsx#L77-L83). Това не удостоверява живите адреси или права.
4. За локалния вариант [диспечерът](repair-dispatcher.mts) монтира [приемника на Jarvis](jarvis-dispatch.mts) на `127.0.0.1:8790/repair-dispatch`. Използвайте **един** диспечер и една база за този проект. Не пускайте паралелен работник. Няма публичен маршрут на сайта. **Стоп**, ако липсват проверима разписка, ограничени права или частен транспорт. Успешен HTTP отговор на webhook сам по себе си не стига.

## Локалният диспечер

- Проверете корена в `servers` на `/api/openapi` на инсталацията. За [пълния адрес в Kaneo](https://github.com/usekaneo/kaneo/blob/784f16fa3cf7535efecbfe4ed31d44e2f1a327f3/apps/web/src/lib/task-link.ts#L49) може да оставите `{workspaceId}` буквално. Ако го няма при създаването, relay-ят чете `GET /task/{id}` след трайното записване на номера. Проектът в пътя е действителното ID от настройката. Не използвайте име на проект или номер вместо ID.
- На стария договор без `projectId` локалният диспечер добавя само фиксирания проект. Преди всяко предаване проверява отново задачата с отделен ключ само за четене: ID, проект, номер, `backlog`, изрично без изпълнител, първи ред `Live OS: <incident>` и маршрут. При несъответствие не изпраща нищо на агент.
- [Archestra A2A](https://archestra.ai/docs/agents/triggers-and-channels/webhook-a2a): един `SendMessage` с `returnImmediately:true`. Записва ID на изпълнението, не текста от модела. При Костадин вместо това публикува само `alarm` в Notify и връща `approvalPending:true` след потвърждение. Никога не изпраща решение.
- На 30 секунди само `GetTask` за отворените изпълнения. Изисква краен `agent-response` с `incident`, `taskId`, `outcome` (`reviewed` или `blocked`) и `evidenceRef` към отчета на борда. Липсващ или чужд отчет, прекъсната работа или 15 минути без отчет водят до сигнал. При неясно възлагане няма повторен старт. При непотвърдено известие проверете журнала. Отчетът не е доказателство, че проблемът е решен.

## Договор с Jarvis

`jarvisDispatch(db, key, intake)` е Node 24 HTTP обработчик, не демон. `db` е отделна постоянна SQLite база при Jarvis, с един собственик, не базата на Live OS или на relay-а. Входът е само от relay-а, с отделно `Authorization: Bearer …`, през защитен частен канал. Не се подават текст на грешката, инструкции, адреси или ключове в тялото.

- `POST /repair-dispatch`, JSON до 2048 байта, `Idempotency-Key` = `incident`. Точни полета: `incident, projectId, taskId, number, owner, mode:approval_required, reportRequired:true`. Без изпълнение. Повторение със същите данни чете, конфликт връща 409.
- `intake.review(job)` проверява през Jarvis проекта, номера, ID, неназначения backlog и първия ред `Live OS: <incident>` **преди** еднократен запис за преглед. Coolify → Ops Watcher, Proxmox и скриптове → DevOps, агент → Jarvis за преценка. Това не разрешава системна промяна. Само Jarvis възлага и дължи отчет. Сигурност → единствено `intake.holdForOwner(job)` за чакащо решение на Костадин, не задача за изпълнение. Самото „Оправи“ не е одобрение.
- `intake.receipt(incident)` чете трайното потвърждение от самия Jarvis и при `GET /repair-dispatch?incident=…`. Изискват се съвпадащи `incident, projectId, taskId, number, owner, mode`, `accepted:true` и за Костадин `approvalPending:true`. Първичният ключ в `repair_claims` предотвратява повторно извикване, **не** е потвърждение. Не връщайте входа като разписка. Ако Jarvis не е Node процес, същото правило за атомарно запазване преди възлагането и траен резултат важи и за неговия приемник.

## Инсталиране след разрешение

Първо проверете статичния потребител `live-os-repair-relay` и UID 63194. При конфликт или нужда от нова самоличност спрете до разрешение. Шаблонът `live-os-repair-relay.sysusers.conf` е за оператора, не се прилага от приложението. Не споделяйте потребител с колектора или моста.

Подгответе `/etc/live-os-repair-relay/`, `/etc/live-os-dispatch/` и `/etc/live-os-kaneo-gateway/` (root, 0700), със съответните `settings.env` от [примера за relay](settings.example.env), [примера за диспечера](repair-dispatcher.example.env), [примера за шлюза](kaneo-gateway.example.env) и `a2a-proxy.env` от [примера за проксито](a2a-proxy.example.env). Задайте точния Tailscale IPv4 на колектора и порт 8789. Само адреси и имена, без секрети. Отделните ключове са root файлове 0600, поне 32 знака без интервали. Подаване само от защитеното хранилище чрез `LoadCredential`, никога в Git, чат, команден ред или журнал.

За диспечера осигурете `verify-key` (само GET на тези задачи през шлюза), `devops-key`, `watcher-key`, `jarvis-key` и `notify-key`. A2A ключовете са локални и минават през [a2a-proxy.mts](a2a-proxy.mts) на `127.0.0.1:8791` (unit `live-os-a2a-proxy`, собствен потребител): всеки ключ е обвързан само за своя закачен `/v2/a2a/<UUID>` и само `SendMessage`/`GetTask`; единствената upstream Archestra самоличност (`/etc/live-os-dispatch/archestra-key`, отделен service account) я държи само проксито, защото org агентите иначе се достигат с един ключ всички. `notify-key` е отделен service account към Archestra MCP gateway само с `notify__publish_event`. Проверете реалните права: без промени на системата, общ достъп, решения или администриране. Инструкцията до модела не налага тези ограничения. Проверете `REPAIR_NOTIFY_TOOL` с инсталирания издател: `type, source, title, body, ref_id` и JSON потвърждение с ID, `ok:true` или `accepted:true`.

За relay-а поставете `board-key` от ограничения шлюз. При първо стартиране `live-os-repair-keys` създава автоматично другите два транспортни ключа по 32 случайни байта. Не презаписва съществуващи ключове и не генерира нови върху съществуваща база. При частична конфигурация спрете и сверете с хранилището. Отстранявайте крайния нов ред при директното прехвърляне на `read-key` в защитена променлива на сървъра в Coolify. Без build аргументи, показване или копиране през чата.

| Файл | Къде се използва |
| --- | --- |
| `read-key` | Само Live OS → relay. Съвпада с `LIVEOS_REPAIR_KEY`. |
| `board-key` | Само relay → ограничения Kaneo шлюз. |
| `dispatch-key` | Само relay → приемника на Jarvis. |

Не добавяйте `*_FILE` или `REPAIR_STORE` в `settings.env`. Те идват от unit-а. Един писател, една постоянна директория `/var/lib/live-os-repair-relay/`, без втора реплика или временен том. Слушателят е HTTP; ползвайте loopback зад частен TLS proxy или точния Tailscale адрес с достъп само от сървъра на Live OS. Не публикувайте порта. Не допускайте автоматични повторения на записи от прокси.

```sh
cd /opt/live-os/ops
install -m 0644 live-os-repair-relay.sysusers.conf live-os-dispatch.sysusers.conf live-os-kaneo-gateway.sysusers.conf live-os-a2a-proxy.sysusers.conf /etc/sysusers.d/
systemd-sysusers live-os-repair-relay.sysusers.conf live-os-dispatch.sysusers.conf live-os-kaneo-gateway.sysusers.conf live-os-a2a-proxy.sysusers.conf
systemd-analyze verify ./live-os-repair-*.service ./live-os-kaneo-gateway.service ./live-os-a2a-proxy.service
install -m 0644 live-os-repair-*.service live-os-kaneo-gateway.service live-os-a2a-proxy.service /etc/systemd/system/
systemctl daemon-reload
systemctl enable --now live-os-kaneo-gateway.service live-os-a2a-proxy.service live-os-repair-dispatcher.service live-os-repair-relay.service
systemctl is-active live-os-kaneo-gateway.service live-os-a2a-proxy.service live-os-repair-dispatcher.service live-os-repair-relay.service
```

Проверете и пътя от контейнера на Live OS до частния адрес. Внедрете само одобрената версия на сайта, с постоянния том. За трите бутона тя трябва да включва и промяната в чата. Базата на диспечера е `/var/lib/live-os-dispatch/dispatch.sqlite`. Едва след проверките Jarvis задава на **сайта** `LIVEOS_REPAIR_URL` (точно до `/repairs`), `LIVEOS_REPAIR_KEY` и `LIVEOS_BOARD_ORIGIN` (само origin на UI, без крайна черта). Ключовете на Kaneo и Jarvis не отиват там. `LIVEOS_GUARD_KEY` е за [друга проверка](../docs/GUARD.md). Нито той, нито бутоните за одобрение включват „Оправи“.

## Доказателство и отказ

- Само при разрешен тестов случай: „Остави за по-късно“ за **проблем** → 1 неназначена задача, 0 възлагания. „Оправи“ от друга повърхност → същият номер и линк, 1 потвърждение от Jarvis. Повторение, повторен вход и четене след рестарт → пак 1 и 1. Проверете маркера, броя на записите при Jarvis и статуса на борда, не само HTTP 200. За разлика от това „По-късно“ за **одобрение** е само локално и не създава задача.
- При изгубен отговор от Jarvis само GET сверява с реалния му запис; дори преместена карта не доказва възлагане. При неизвестно създаване (`creating`) спрете записа, сверете маркера на борда и възстановете съпоставянето под контрол на оператора. При изгубена база не стартирайте с празна. Никакъв автоматичен втори POST, изчистване на резервации или изтриване на задачи.
- Връщане: първо възстановете предишните настройки и версия на сайта, после спрете relay-а. Сверете започнатите задачи и отчетите преди спиране на диспечера. Запазете базите, ключовете и вече поетите задачи. При връщане към стара ревизия оставете маршрута изключен до сверка. Спирането не отменя възлагания.
