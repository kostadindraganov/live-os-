# Хранилища · договор между събирача и панела

## За интерфейса

След избор на възел: `GET /api/storage?nodeId=${encodeURIComponent(node.id)}`. Типът е [`StorageView`](../src/lib/storage.ts). Заявката изисква сесия, връща `private, no-store` и ползва последния общ прочит. Не изпълнява команди по адрес или име от браузъра. Без сесия: 401. Невалиден, повторен или допълнителен параметър: 400. Недостъпни данни за познат тип: 200 с обяснение, не измислен празен списък.

1. **Първо обобщението**: `summary.about`, `status`, `reason`, `count` + `unit`, `sizeBytes` (използвано), `capacityBytes` (капацитет), `updatedAt`, `source` и `checkedAt`. `checkedAt` е моментът на проверката, никога заместител на последна промяна. Времената са ISO 8601; `serverNow` е часовникът на сайта. `mode:mock` не е живо измерване.
2. **След това съдържанието**: разгъваеми `groups[]` с `name`, `count`, `status`, `reason`, `categories[]` (име и брой **видими** елементи), `items[]`. Елементът има `name`; допълнително само когато има данни: `category`, `count` + `countUnit` (`rows`, `nodes`, `facts`, `documents`), `sizeBytes`, `capacityBytes`, `updatedAt`, `availability`. Ако има `nodeId`, това е вече познат идентификатор за избор на възел, не URL или команда. Имената са обикновен текст. При смяна на възела игнорирайте закъснелия отговор за предишния.
3. `status` е за **четимостта**, не за здравето на услугата: `ok` — списъкът е прочетен; `partial` — само част; `unreadable` — не се чете; `stale` — няма свежи данни. Покажете причината. При `null` използвайте `summary.missing[поле]` или `summary.reason`, никога `0`. Измерената нула си е нула. Отказана, непълна или стара страница не доказва липса на записи. При прекъснат източник или възраст над три минути няма текущи бройки или имена.

## Кое откъде идва

| `nodeId` | Безопасен обхват |
| --- | --- |
| `baalda`, `baalda/vault/<id>` | [Baalda `list_vaults` и `list_notes`](https://github.com/naveedharri/baalda/blob/d6e3c4ab750d0cebf442bddc24637ce51602224e/app/apps/server/src/mcp/service.ts#L962-L976). От `relPath` остават първата папка и името на файла. Не се чете бележка. Няма текст, пълен път, разрешения, ID на документи или курсори. Скриват се лични и чувствителни имена. До 5 хранилища, 3 страници по 200 на хранилище. |
| `corpus`, `corpus/table/<schema.table>` | `duckdb_corpus_read__list_tables` и само действително подаден `collections` или обявен `duckdb_corpus_read__list_collections`. Не се изпраща SQL. Таблица не се брои за колекция. |
| `register`, `register/base/<id>` | NocoDB `listworkspaces`, `listbases`, `gettableslist` — до 5 работни пространства и детайли за 5 бази. Без четене на редове за тази справка. |
| `brain` | [Hindsight `list_banks`](https://github.com/hindsightai/hindsight/blob/fc7ea87f381ddba852e4038da6d8fb1539415ec7/hindsight-api-slim/hindsight_api/mcp_tools.py#L2008-L2031) само при обявен достъп. Име, предоставен `fact_count`, `last_write_at` или обновяване. Няма мисия, инструкции или памет. |
| `omnigraph`, `omnigraph/graph/<id>` | `omnigraph__graphs`: имена, брой, подадени `node_count` и време. Без съдържание на възли или връзки. |
| `vault` | [Archestra `list_runtime_credentials`](https://github.com/archestra-ai/archestra/blob/16e227a69909586bba284be2b240dc81fdb5c1df/platform/backend/src/archestra-mcp-server/credentials.ts#L130-L144) — само име и тип на дефиниция, групиране и брой. При липса на надежден тип остава броят. Без стойности, ключове, описания, потребители или индивидуални заявки. Картата и чатът не получават тези имена. |
| `proxmox`, `proxmox/host/<id>` | `/api2/json/cluster/resources`, само `type=storage`. `disk` и `maxdisk` са байтове. Споделеното хранилище е едно, независимо от броя машини. Противоречащи си измервания не се сумират. |
| `coolify`, `coolify/app/<uuid>` | Само `persistent_storages`, групирани по приложение. Никога файлове или пътища. До 8 приложения. Допълнителният [GET за томове](https://coolify.io/docs/api/endpoints/applications/list-storages-by-application-uuid) е изключен без отделен ключ само за метаданни. |

За Brain и Corpus опционалният инструмент трябва да е видим в `tools/list` на съществуващия шлюз. При скрит каталог не се заобикалят правата. За Coolify **не използвайте** ключ с право за чувствителни данни: [сървърът може да включи файлово съдържание](https://github.com/coollabsio/coolify/blob/e3e8348ef09fa51fa2ab730847435c3d0d8c5875/app/Http/Controllers/Api/ApplicationsController.php#L5551-L5573). Само при потвърдено ограничение `read` без `read:sensitive` подайте самостоятелна systemd идентичност чрез `LoadCredential=coolify-storage:<защитен файл>` и `Environment=COOLIFY_STORAGE_KEY_FILE=%d/coolify-storage`. Без нея използваме единствено вече предоставените метаданни или връщаме причина.

Детайлите са в отделно поле `storage` на частната снимка, не във `state.json`, известията, публичната проверка за здраве или `/api/status`. До 32 групи и 240 видими елемента на източник, до 160 на списък. Бройките при ограничение се показват само при известен общ брой. Ако имената биха надвишили лимита от 4 MiB на сайта, не се изпраща каталогът, вместо да се загуби картата.
