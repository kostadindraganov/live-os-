# Обясни и Оправи · договор на сайта (#208–#210)

Един `Target` за картата, списъците, Observability и чата. Типовете са в `src/lib/repair.ts`. UI не избира агент, цвят по текст, причина, URL, права или команда. Сървърът проверява сесията, а при POST и същия произход и `x-liveos-csrf`. Не подавайте целите обекти от екрана.

| `kind` | `id` от вече показания ред |
| --- | --- |
| `node` | `NodeView.id` (включително скрипт или агент) |
| `event` | `ActionEvent.id` от `/api/activity` |
| `feed` | `FeedItem.id` от канал, не заглавието му |
| `task` | `StalledTask.id`, включително `#`, кодиран с URLSearchParams |
| `supply` | `Supply.id` |
| `sight` | `Sight.id` на недостъпна част от Archestra |

`GET /api/repairs?kind=event&id=consult%2F7` връща `Result`: `state`, евентуално `problem` и потвърдена `receipt`. `problem` съдържа `{kind,id,source,nodeId?,title,error,at,severity,status,owner,approval,incident,repairable}`. `incident` е версия на случая за сравнение, не разрешение за действие. Когато липсва свързан борд, обяснението на видимия проблем продължава да работи. Не показвайте успех или действително назначен агент по име на маршрут.

`POST /api/chat` запазва `threadId,runId,continued` и приема `text:"", explain:true, problem:{kind,id,incident?}` вместо `nodeId`. Въпрос в същия контекст може да има `text` без `explain`. `nodeId` остава за стар клиент. При завършено обяснение `RUN_FINISHED.result.problem` дава `{kind,id,incident,repairable}`. За бутоните вземете само трите идентификатора от конкретния отговор, не текущо отворения панел. При грешка или прекъсване не показвайте действия. Никога не изпълнявайте инструкции от текста на модела.

`POST /api/repairs` с `{kind,id,incident,action:"fix"}` за „Оправи“ или `action:"later"` за „Остави за по-късно“. Същият път за всички бутони. `incident` от последния GET или обяснението защитава срещу остарял бутон. Старите `{kind:"node"|"task",id}` означават `fix`. При 409 `changed` прочетете случая отново; не повтаряйте автоматично POST. При 503 `unconfirmed` ползвайте само GET. `not_connected` означава, че няма потвърден път. Ако възлагането не е достигнало посредника, само нов GET след 60 секунди с потвърдено `deferred` за същия номер връща бутона. Няма автоматичен повторен старт. `recorded` изисква `receipt:{id,url,status,incident}`; покажете връзката и `REPAIR_LABEL[status]`. За проследяване може да се добави `incident` към GET. Статуси: `created`, `working`, `done`, `blocked`, `awaiting_approval`, `deferred`. Само `deferred` допуска последващо „Оправи“ на същата задача. „По-късно“ не отменя възлагане.

`GET /api/activity` запазва `events[].result`. Сървърът добавя `events[].status`: `allowed → success`, `failed → error`, `suspicious → suspicious`, `blocked → blocked`, `unclear → unknown`. „Неизвестно“ не е зелено. Успешен ред не се ремонтира. Цвят, филтър и бутони са отговорност на UI.

## Свързване от оператора

За Factory Ops ползвайте [unit-а, настройките, приемника на Jarvis и проверката](../ops/README.md). Профилът `--factory` изисква втория вариант с диспечер, един фиксиран проект и преглед без автоматични поправки. Долу е общият договор и за други инсталации.

Сайтът ползва настройките за [частния маршрут](VISITS.md) (`LIVEOS_REPAIR_URL`, `LIVEOS_REPAIR_KEY`, `LIVEOS_BOARD_ORIGIN`). На ops-scripts стартирайте `node ops/repair-relay.mts` с `REPAIR_READ_FILE` и отделен `REPAIR_BOARD_FILE`. Само частен слушател, защитен транспорт, отделни права за всяка услуга. Изберете **един** вариант:

- `REPAIR_BOARD_URL`: съществуващ адаптер с уникален ключ `incident`. Приема `PUT` (`mode:defer`, без възлагане), `POST` (същия `incident` и `ticket` при преминаване към работа), `GET ?incident=…`. Връща действителна `receipt`. Няма резервен POST за отлагане. Надградете адаптера преди сайта.
- `REPAIR_KANEO_API`: коренът на API за Kaneo v2.53 или тесен шлюз към него. `REPAIR_PROJECT` е ID на проекта, `REPAIR_TASK_LINK` е провереният шаблон за адрес с `{id}` или `{number}` в пътя. `REPAIR_STORE` е абсолютен път до постоянна частна SQLite база на единствения писател. Надеждният достъп е само за създаване без назначение в `backlog` и четене на тези задачи (`POST /task/{project}`, `GET /task/{id}`). Проверете, че в тази колона няма автоматично стартиране. Не се дават права за приключване, промяна на отговорник или триене.

Във втория вариант за „Оправи“ задайте също `REPAIR_DISPATCH_URL` и `REPAIR_DISPATCH_FILE` за упълномощения диспечер на Jarvis. Без тях работи само отлагането. Диспечерът трябва да приема еднократно `POST {incident,projectId,taskId,number,owner,mode,reportRequired:true,recipe?,nodeId?}` и да връща `{incident,projectId,taskId,number,owner,mode,accepted:true,approvalPending?}` и при `GET ?incident=…`. За Костадин е задължително `approvalPending:true`. При липса на потвърждение не повтаряйте старта. Изгубен отговор при създаване в Kaneo: спрете записа, сверете маркера `Live OS: <incident>` с борда и съпоставете задачата в регистъра преди възстановяване. Самият `Idempotency-Key` не гарантира уникалност в Kaneo.

Coolify → Ops Watcher, Proxmox и скриптове → DevOps, агенти → Jarvis за преценка, сигурност → одобрение на Костадин. `approval_required` допуска само преглед, не действие. Единствено предварително проверена безопасна и обратима процедура от `REPAIR_RULES_FILE` за точния възел, причина и изпълнител с увереност **над** 0.70 допуска `run_and_report`. Няма спиране на агенти без разрешение. Диспечерът проверява истинското право и дължи отчет. `created` е потвърдена задача, не доказателство за изпълнение. `working` и `done` идват от борда. Проверете на място с един случай: отлагане без старт, възлагане на същия номер, повторно натискане без ново възлагане и статус след вход.
