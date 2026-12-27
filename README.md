# Live OS

Частно табло за фабриката на Костадин. Показва всички системи на една карта, казва кое е спряно и колко стари са данните.

Колекторът само чете системите. Сайтът записва решенията на Костадин. При [отделно свързване на „Оправи“](ops/README.md) може да създаде задача и да поиска преглед от Jarvis, но не извършва системни промени.
Канали: Аларми, Доклади, Учене, Скриптове и Диагностика. Картата е само 2D.

**Решение от 27.12.2026:** Задачите, дизайнът и приемните проверки за картата са само за 2D. Входовете към 3D са скрити. Кодът се пази, но не се планират и не се разработват 3D функции до ново решение на Костадин.

Чатът е кръглият бутон долу вдясно. „Обясни“ при проблем пита агента с фактите от сървъра.

## Run it

Needs Node 24.

```bash
npm ci
cp .env.example .env    # set LIVEOS_PASSWORD, 16+ characters
npm run dev
```

`npm run check` runs lint, types, unit tests, the build and the browser tests. `npm run secrets` runs the secret scan (needs [gitleaks](https://github.com/gitleaks/gitleaks)).

## How it fits together

```
ops-scripts ──JSON, read-only key──> Live OS server ──checked fields only──> browser
```

| Where | What |
|---|---|
| `src/lib/contract.ts` | The data contract. Everything that crosses a boundary is defined here. |
| `src/lib/state.ts` | Working / stopped / unknown / not connected, and the wording. |
| `collector/` | The program for ops-scripts that reads the systems and serves the data. |
| `src/lib/pillars.ts`, `layout.ts` | The 14 known systems, 13 of which have map positions. The vault stays in the list and details. |
| `src/server/` | Login, sessions, sources, and the keepers that hold the last good state. Never reaches the browser. |
| `src/components/building.tsx` | The isometric buildings, one silhouette per system. |

The chat is described in [docs/CHAT.md](docs/CHAT.md). Deadlines and supplies are in [docs/SUPPLIES.md](docs/SUPPLIES.md). Backups are in [docs/BACKUPS.md](docs/BACKUPS.md). Approvals are described in [docs/APPROVALS.md](docs/APPROVALS.md). The workers that show them in Nod and OpenMausBot are in [docs/APPROVAL-WORKERS.md](docs/APPROVAL-WORKERS.md). The endpoint format is in [docs/DATA-CONTRACT.md](docs/DATA-CONTRACT.md). Deployment and rollback are in [docs/DEPLOY.md](docs/DEPLOY.md).

## Rules worth knowing before you change something

- **Every page and route handler checks the session itself.** `proxy.ts` only sets the Content Security Policy. A test finds all routes on disk and fails if one answers without a session.
- **Old data is never shown as healthy.** After 3 minutes without a report a system becomes "Неизвестно", with its age.
- **A failed source never empties the map.** The last state stays and ages. A part disappears only after 3 good snapshots without it, and an unreadable row is not an absence. The 14 known systems never disappear.
- **The first screen holds the map, the three message channels and critical errors.** All else opens on a tap, one thing at a time.
- **Red means a problem that needs him. What is only stopped is a grey count. Cobalt means working now.** Neither is the colour of a button: plum asks the agent, green allows, ink refuses, white is everything else. Nothing has a dark outline, the open part is lifted instead. Raised sheets and the coloured icons (`tile.tsx`) belong to the side panel, the chat and the profile, not to the map or the other pages. Small errors are a grey count. Form errors are not red either.
- **A script that found a problem is not a broken script.** Exit code 10 is a grey note. Any other failure is red.
- **The relief is wider than its frame.** Whatever stands next to the map has `over-map`. Round buttons over the page go in `float-stack`,
  where a new one takes its own place. `tests/e2e/layers.spec.ts` checks both.
- **Movement means traffic.** Dots flow along each [active line](collector/README.md#what-moves-a-line) until the activity ends. The arrival pulse and the building's response play once per new snapshot, never for a repeat poll. Reduced motion keeps the static highlight.
- **An approval is one answer to one request.** It is written once, for one task, and signed. There is no "approve all".
- **Sample data says so.** `LIVEOS_DATA_MODE=mock` puts a notice on every screen. The default is `live`.
- **No secrets in this repository.** Settings live in the server environment only.
