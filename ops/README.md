# „Оправи“ · включване от Jarvis след ревю

Сливането не активира услуга. Сайтът говори само с частния relay на `/repairs`. Профилът `--factory` сочи единствено към локалния Kaneo шлюз и локалния диспечер. Не приема пряк адрес към Kaneo, `REPAIR_BOARD_URL`, друг проект или автоматични рецепти. Виж [договора на сайта](../docs/PROBLEMS.md).

- **Остави за по-късно / Направи таск** → една неназначена задача в `backlog`, без агент.
- **Оправи** → същата задача и един потвърден преглед. За сигурност → само известие до Костадин. Няма право за системна промяна или одобрение.

## Преди старт

1. На ops-scripts проверете Node 24 (`/usr/bin/node`), свободни портове 8789–8792 и **целия** прегледан checkout в `/opt/live-os`. Не смесвайте версии на диспечера и проксито. Преди смяна спрете новите заявки, сверете незавършените прегледи, запазете ревизията, настройките и състоянието (до две резервни копия). За SQLite ползвайте консистентен backup, не само `.db` при работещ WAL. Не рестартирайте колектора или моста.
2. Подгответе отделен служебен акаунт за [шлюза](kaneo-gateway.mts). В `KANEO_GATEWAY_UPSTREAM_URL` се задава Archestra `/v1/mcp/<gateway>` само с [двата инструмента на Kaneo v2.53](https://github.com/usekaneo/kaneo/blob/784f16fa3cf7535efecbfe4ed31d44e2f1a327f3/packages/mcp/src/tools/register.ts#L247-L323): `create_task` и `get_task`. `KANEO_GATEWAY_CREATE_TOOL` и `KANEO_GATEWAY_GET_TOOL` са пълните имена с един проверен префикс (`kaneo__` или `kaneo_archestra_oauth__`). Няма автоматично търсене или замяна. **Без общ ключ, лична или администраторска сесия, включително зад MCP.** Само `task:create` и `task:read` не ограничават проекта, полетата или колоната. Проверете, че `backlog` не стартира автоматизация.
3. Проверете точния API корен и копирайте от вече известна задача шаблона за UI връзката. Поставете **буквално** `{id}` вместо идентификатора на задачата, не вместо проекта или номера. Формата е `/dashboard/workspace/<workspace>/project/<project>/task/{id}`. Проверени по [маршрутите на Kaneo v2.53.0](https://github.com/usekaneo/kaneo/blob/784f16fa3cf7535efecbfe4ed31d44e2f1a327f3/apps/api/src/task/index.ts#L292-L322), [създаването](https://github.com/usekaneo/kaneo/blob/784f16fa3cf7535efecbfe4ed31d44e2f1a327f3/apps/api/src/task/controllers/create-task.ts#L145-L174) и [връзките в UI](https://github.com/usekaneo/kaneo/blob/784f16fa3cf7535efecbfe4ed31d44e2f1a327f3/apps/web/src/components/home/week-strip.tsx#L77-L83). Това не удостоверява живите адреси или права.
4. За локалния вариант [диспечерът](repair-dispatcher.mts) монтира [приемника на Jarvis](jarvis-dispatch.mts) на `127.0.0.1:8790/repair-dispatch`. Използвайте **един** диспечер и една база за този проект. Не пускайте паралелен работник. Няма публичен маршрут на сайта. **Стоп**, ако липсват проверима разписка, ограничени права или частен транспорт. Успешен HTTP отговор на webhook сам по себе си не стига.

## Граница на Kaneo · `127.0.0.1:8792`

- `POST /task/l03oktdmv53u9lywcy685oq3` само с `board-key`. JSON до 32 KiB, точни полета `title` (до 300 знака), `description` (до 8000), `status` = `backlog`, `priority` = `high` или `medium`. Първият ред е `Live OS: <incident>`, където `incident` е стойността на `Idempotency-Key`. Никакво поле за назначение, дори със стойност `null`.
- `GET /task/{id}` с `board-key` или `verify-key` само по потвърден ID в `/var/lib/live-os-kaneo-gateway/created.db`. Няма списък, други методи, варианти на пътя, параметри или промяна. GET и повторен POST сверяват ID, проект и маркер дори след преместване на картата. Връщат се само данните за проверка и връзката, без наблюдението след втория ред.
- Резервацията се записва **преди** извикването на Kaneo. При създаване се изискват изрично `userId: null`, липса на назначение и `backlog`. Частичен или неизвестен резултат не разрешава четене на непотвърдена задача или нов опит за създаване.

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

Jarvis подава ключовете директно между системите. Валидирайте действителните права в Archestra, не само имената. Различни акаунти за Kaneo, A2A и Notify; никакъв достъп за решения, администриране или системни промени. При по-широки права или непотвърдена изолация **спрете**, без резервен общ ключ.

| Самоличност | Разрешена посока и действие |
| --- | --- |
| `read-key` | Сървърът на Live OS → relay. Същият като `LIVEOS_REPAIR_KEY`. |
| `board-key` | Relay → Kaneo шлюз: само описаните POST и GET. |
| `dispatch-key` | Relay → диспечер на `127.0.0.1:8790/repair-dispatch`. |
| `verify-key` | Диспечер → Kaneo шлюз: само описаният GET. |
| `devops-key`, `watcher-key`, `jarvis-key` | Диспечер → [A2A прокси](a2a-proxy.mts) на `127.0.0.1:8791`. Три различни ключа, всеки само за своя `/v2/a2a/<UUID>`. |
| `notify-key` | Само публикуване с `notify__publish_event` през отделен `REPAIR_NOTIFY_URL` на `/v1/mcp/<gateway>`. Не е ключ за четене или решение. |
| `KANEO_GATEWAY_UPSTREAM_FILE` | Само в Kaneo шлюза. Отделен `archestra-key` от директорията на шлюза. |
| `A2A_PROXY_UPSTREAM_FILE` | Само в проксито. Друг `archestra-key` от директорията на диспечера, **не** се предоставя на самия диспечер. |

За всяка от `DEVOPS`, `WATCHER`, `JARVIS` задайте еднакъв UUID в `A2A_PROXY_<роля>_AGENT` и в края на `REPAIR_<роля>_URL`. `A2A_PROXY_UPSTREAM_URL` е само origin на Archestra. Проксито приема `SendMessage` само със структурирания договор за преглед, не свободен текст. Само то съставя съобщението до агента. `GetTask` изисква `historyLength:0` и потвърдено изпълнение от същата роля и маршрут в `/var/lib/live-os-a2a-proxy/reviews.db`. Пропуска само съответния отчет, без история. Диспечерът и проксито трябва да са от **една ревизия**. Не започвайте с празен регистър при незавършени стари прегледи.

`live-os-repair-keys` е еднократната подготовка на `read-key` и `dispatch-key` при първо включване от Jarvis. Пропуска се при наличен ключ или база. При частична конфигурация спрете и сверете с хранилището. Не добавяйте `*_FILE`, `*_STORE` или `STATE_DIRECTORY` в `settings.env`/`a2a-proxy.env`. Задават се от systemd. По един писател на база, без втора реплика или временен том.

Само порт 8789 се достига от сървъра на Live OS: частен TLS proxy към loopback или точния Tailscale адрес на ops-scripts с ограничен достъп. Няма публичен порт. Без автоматични повторения на записи. Портове 8790–8792 са само на loopback.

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

Проверете пътя от контейнера на Live OS до частния адрес и отделните постоянни бази, включително `/var/lib/live-os-repair-relay/deliveries.db` и `/var/lib/live-os-dispatch/dispatch.sqlite`. Уверете се, че уеб приложението ползва постоянен том. Едва след това Jarvis задава в Coolify **само за изпълнение на сървъра**, без build аргументи:

- `LIVEOS_REPAIR_URL` — пълният частен адрес до `/repairs`;
- `LIVEOS_REPAIR_KEY` — директно от `read-key`, без крайния нов ред;
- `LIVEOS_BOARD_ORIGIN` — само origin на UI от `REPAIR_TASK_LINK`, без крайна черта.

Нито един друг ключ от таблицата не влиза в сайта. `LIVEOS_GUARD_KEY` е за [друга проверка](../docs/GUARD.md). Нито той, нито бутоните за одобрение включват „Оправи“.

## Доказателство и отказ

- Само при разрешен тестов случай: „Остави за по-късно“ за **проблем** → 1 неназначена задача, 0 възлагания. „Оправи“ от друга повърхност → същият номер и линк, 1 потвърждение от Jarvis. Повторение, повторен вход и четене след рестарт → пак 1 и 1. Проверете маркера, действителния ID и номер в Kaneo, едно изпълнение в Archestra и отчет за същия случай, не само HTTP 200. За разлика от това „По-късно“ за **одобрение** е само локално и не създава задача.
- При изгубен отговор от Jarvis само GET сверява с реалния му запис; дори преместена карта не доказва възлагане. При неизвестно създаване (`creating`) спрете записа, сверете маркера на борда и възстановете съпоставянето под контрол на оператора. При изгубена база не стартирайте с празна. Никакъв автоматичен втори POST, изчистване на резервации или изтриване на задачи.
- Връщане: първо възстановете предишните настройки и версия на сайта, после спрете relay-а. Сверете започнатите задачи и отчетите преди спиране на диспечера. Запазете базите, ключовете и вече поетите задачи. При връщане към стара ревизия оставете маршрута изключен до сверка. Спирането не отменя възлагания.
