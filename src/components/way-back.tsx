"use client";

import { ChevronDown, CircleHelp, HardDriveDownload, type LucideIcon, OctagonX, ShieldCheck } from "lucide-react";
import { useState } from "react";
import { type Answer, BACKUP_LABEL, type Backups, sizeText, wayBack } from "@/lib/backups";
import { ageText, isStale } from "@/lib/state";
import { useLive, usePolling } from "./live-store";
import { Num } from "./num";
import { PROBLEM, Tile } from "./tile";

const SIGN: Record<Answer, [LucideIcon, string]> = {
  tested: [ShieldCheck, "#1f8a5b"], untested: [HardDriveDownload, "#2485c4"], failed: [OctagonX, PROBLEM], none: [OctagonX, "#6b7a94"], unknown: [CircleHelp, "#6b7a94"],
};
const restoreNote = (note?: string) => note && /^backup file(?: is|:)? empty[.!]?$/i.test(note.trim())
  ? "Файлът на архива е празен." : note ?? "";
const clock = new Intl.DateTimeFormat("bg-BG", { timeZone: "Europe/Sofia", day: "numeric", month: "long", year: "numeric", hour: "2-digit", minute: "2-digit" });

/** "Мога ли да се върна": one answer, and behind it when, where, how big, and who says so. */
export function WayBack({ id }: { id: string }) {
  const now = useLive((s) => s.now);
  const [backups, setBackups] = useState<Backups | null | undefined>();
  const [failed, setFailed] = useState(false);
  usePolling<{ backups: Backups | null }>("/api/backups", (next) => {
    setFailed(!next);
    setBackups(next?.backups ?? null);
  }, true);
  const current = useLive((s) => s.online && s.status.source.state === "ok" && !!s.status.source.generatedAt && !isStale(s.status.source.generatedAt, s.now));
  // There from the first moment: a row that comes later would move the panel under his finger.
  const loading = backups === undefined;
  const { answer, text, backups: found, restore } = wayBack(id, current ? backups : null);
  const newest = found[0];
  const oldCopy = newest && now - Date.parse(newest.at) >= 86_400_000;
  const oldCheck = newest && now - Date.parse(newest.checkedAt) >= 86_400_000;
  const hub = id === "archestra";
  const [Icon, color] = SIGN[answer === "tested" && (oldCopy || oldCheck) ? "untested" : answer];
  return (
    <details name="inside" data-way={loading ? "loading" : answer} className="group mt-6 border-y border-edge">
      <summary className="flex min-h-16 list-none items-center gap-4 py-3 [&::-webkit-details-marker]:hidden">
        <Tile Icon={Icon} color={color} />
        <span className="min-w-0 flex-1">
          <span className="block text-lg font-bold">Мога ли да се върна</span>
          <span className="block text-soft"><Num>{loading ? "Проверявам архивите…" : `${text}${newest && !hub ? `. Архив ${ageText(newest.at, now)}` : ""}`}</Num></span>
          {hub && newest && <span className="block text-soft" data-backup-age>Последен архив: <Num>{ageText(newest.at, now)}</Num>.</span>}
          {(oldCopy || oldCheck) && <span className={`mt-1 block ${hub ? "text-soft" : "font-semibold"}`}>{oldCopy ? "Последното копие е на поне 24 часа." : ""} {oldCheck && "Няма проверка на копието през последните 24 часа."}</span>}
        </span>
        <ChevronDown aria-hidden="true" className="size-5 shrink-0 text-soft transition-transform group-open:rotate-180" />
      </summary>
      <div className="space-y-4 pb-4" hidden={loading}>
        {!!found.length && <p className="text-soft">Часовете са за София. Датата на проверката показва кога архивът е видян, а не кога е изпробвано връщане.</p>}
        {found.slice(0, 4).map((b) => (
          <dl key={`${b.kind}${b.at}${b.where}`} className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-1 text-soft [&_dd]:text-right [&_dd]:text-ink [&_dd]:wrap-anywhere">
            <dt className="col-span-2 font-bold text-ink">{BACKUP_LABEL[b.kind]}</dt>
            <dt>Създаден</dt><dd>{clock.format(Date.parse(b.at))}</dd>
            <dt>Къде</dt><dd>{b.where}</dd>
            <dt>Размер</dt><dd><Num>{b.sizeBytes === undefined ? "Не се чете" : sizeText(b.sizeBytes)}</Num></dd>
            <dt>Видян в отчета</dt><dd><time dateTime={b.checkedAt}>{clock.format(Date.parse(b.checkedAt))}</time></dd>
            <dt>Източник</dt><dd>{b.source}</dd>
          </dl>
        ))}
        <div>
          <p className="font-bold">Изпробвано връщане</p>
          <p className="text-soft">{restore ? `${restore.ok ? "Успешно" : "Неуспешно"}, ${clock.format(Date.parse(restore.testedAt))}. ${restoreNote(restore.note)} Източник: ${restore.source}.` : "Няма запис за опит. Архив, който не е пробван, може и да не се отвори."}</p>
        </div>
        {backups && (backups.machine !== "ok" || !backups.covered.includes(id)) && <p className="text-soft">Архив на машина: {backups.machine === "denied" ? "Proxmox отказва на ключа на събирача." : backups.machine === "partial" ? "част от хранилищата не се четат." : backups.machine === "ok" || backups.machine === "off" ? "не е зададено коя машина е на тази система." : "Proxmox не се чете в момента."}</p>}
        {current && backups?.file === "ok" && !found.some(b => b.kind === "file") && <p className="text-soft">В отчета няма файлов архив за тази система.</p>}
        {backups && backups.file !== "ok" && <p className="text-soft">Файлов архив: {backups.file === "missing" ? "на ops-scripts още няма проверка, която да ги записва." : "файлът от проверката има грешка."}</p>}
        {(!current || backups === null) && <p className="text-soft">{failed || !current ? "Няма актуална справка за архивите." : "Колекторът не е върнал разпознаваем отчет за архивите."}</p>}
      </div>
    </details>
  );
}
