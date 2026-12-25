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

`POST /api/repairs` с `{kind,id,incident,action:"fix"}` за „Оправи“ или `action:"later"` за „Остави за по-късно“. Същият път за всички бутони. `incident` от последния GET или обяснението защитава срещу остарял бутон. Старите `{kind:"node"|"task",id}` означават `fix`. При 409 `changed` прочетете случая отново; не повтаряйте автоматично POST. При 503 `unconfirmed` ползвайте само GET. `not_connected` означава, че няма потвърден път. `recorded` изисква `receipt:{id,url,status,incident}`; покажете връзката и `REPAIR_LABEL[status]`. За проследяване може да се добави `incident` към GET. Статуси: `created`, `working`, `done`, `blocked`, `awaiting_approval`, `deferred`. Само `deferred` допуска последващо „Оправи“ на същата задача. „По-късно“ не отменя възлагане.

`GET /api/activity` запазва `events[].result`. Сървърът добавя `events[].status`: `allowed → success`, `failed → error`, `suspicious → suspicious`, `blocked → blocked`, `unclear → unknown`. „Неизвестно“ не е зелено. Успешен ред не се ремонтира. Първоначалният филтър остава само за блокирани и подозрителни. Цвят и бутони са отговорност на UI.
