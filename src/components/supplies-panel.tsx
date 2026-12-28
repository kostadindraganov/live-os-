"use client";

import { BadgeCheck, ChevronDown, Coins, Gauge, Gift, type LucideIcon, Repeat, X } from "lucide-react";
import { useEffect, useRef } from "react";
import { type Judged, SUPPLY_LABEL, type SupplyKind, judgeAll } from "@/lib/supplies";
import { ageText } from "@/lib/state";
import { useLive } from "./live-store";
import { Num } from "./num";
import { ProblemActions } from "./problem-actions";
import { PROBLEM, Tile } from "./tile";

const SIGN: Record<SupplyKind, [LucideIcon, string]> = {
  bonus: [Gift, "#a53fb8"], credits: [Coins, "#138da0"], quota: [Gauge, "#2485c4"], subscription: [Repeat, "#7c55c7"], certificate: [BadgeCheck, "#1f8a5b"],
};
const date = new Intl.DateTimeFormat("bg-BG", { timeZone: "Europe/Sofia", day: "numeric", month: "long", year: "numeric" });

function Line({ item }: { item: Judged }) {
  const now = useLive((s) => s.now);
  const { supply, tone, text, old } = item;
  const [Icon, color] = SIGN[supply.kind];
  const share = supply.total && supply.left !== undefined && !old ? Math.min(1, supply.left / supply.total) : null;
  return (
    <li>
      <details name="supply" data-supply={supply.id} data-tone={tone} className="group">
        <summary className="flex min-h-16 list-none items-center gap-4 py-3 [&::-webkit-details-marker]:hidden">
          <Tile Icon={Icon} color={tone === "problem" ? PROBLEM : tone === "unread" ? "#6b7a94" : color} />
          <span className="min-w-0 flex-1">
            <span className="block font-semibold break-words">{supply.label}</span>
            <span className={`block break-words ${tone === "problem" ? "font-semibold text-blocked-deep" : tone === "soon" ? "font-semibold text-ink" : "text-soft"}`}><Num>{text}</Num></span>
            {supply.checkedAt && old && <span className="block font-semibold text-soft">Стара проверка · {ageText(supply.checkedAt, now)}</span>}
            {share !== null && <span aria-hidden="true" className="mt-2 block h-2 overflow-hidden rounded-full bg-hollow shadow-[inset_0_0_0_1px_var(--color-edge)]">
              <span className="block h-full rounded-full" style={{ width: `${share * 100}%`, background: tone === "problem" ? PROBLEM : color }} />
            </span>}
          </span>
          <ChevronDown aria-hidden="true" className="size-5 shrink-0 text-soft transition-transform group-open:rotate-180" />
        </summary>
        <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-2 pb-4 text-soft">
          {supply.expiresAt && <><dt>{supply.renews ? "Подновяване до" : "Краен срок"}</dt><dd className="text-right text-ink">{date.format(Date.parse(supply.expiresAt))}</dd></>}
          {supply.tier && <><dt>Достъп</dt><dd className="text-right text-ink">{supply.tier === "free" ? "Само безплатно" : "Платен"}</dd></>}
          <dt>Проверено</dt><dd className="text-right text-ink"><Num>{supply.checkedAt ? ageText(supply.checkedAt, now) : "Никога"}</Num>{supply.checkedAt && old && ". Стара проверка"}</dd>
          <dt>Източник</dt><dd className="text-right break-words text-ink">{supply.source}</dd>
        </dl>
        {(tone === "problem" || tone === "soon") && <ProblemActions kind="supply" id={supply.id} label={supply.label} row />}
      </details>
    </li>
  );
}

export function SuppliesPanel({ close }: { close: () => void }) {
  const title = useRef<HTMLHeadingElement>(null);
  const supplies = useLive((s) => s.status.supplies);
  const now = useLive((s) => s.now);
  const { rows, missing } = judgeAll(supplies, now);
  // „Скоро“ is only a real future deadline, nearest first. An expired date, a paid tier or an empty
  // balance is a problem to read below, never something that is still ahead of him.
  const upcoming = (r: Judged) => (r.tone === "problem" || r.tone === "soon") && r.days !== null && r.days >= 0;
  const near = rows.filter(upcoming).sort((a, b) => a.days! - b.days! || a.supply.label.localeCompare(b.supply.label, "bg"));
  const rest = rows.filter((r) => !upcoming(r));
  useEffect(() => {
    title.current?.focus({ preventScroll: true });
    if (matchMedia("(max-width: 63.99rem)").matches) window.scrollTo(0, 0);
    else if ((title.current?.getBoundingClientRect().top ?? 0) < 0) title.current?.scrollIntoView({ block: "nearest" });
  }, []);
  return (
    <section aria-labelledby="supplies-title" data-testid="supplies" className="reveal sheet p-6">
      <div className="sticky top-0 z-10 flex items-start justify-between gap-2 bg-white py-1">
        <h2 id="supplies-title" ref={title} tabIndex={-1} className="scroll-mt-16 text-3xl leading-tight font-bold outline-none">Срокове и запаси</h2>
        <button type="button" onClick={close} aria-label="Затвори" className="-mt-1 -mr-2 grid size-12 shrink-0 place-items-center rounded-full hover:bg-hollow"><X aria-hidden="true" className="size-6" /></button>
      </div>
      {supplies === undefined && <p className="mt-4 text-lg">Събирачът още не изпраща срокове. Трябва новата му версия.</p>}
      {supplies === null && <p className="mt-4 text-lg">Данните за срокове не се четат.</p>}
      {near.length > 0 ? <>
        <h3 className="mt-6 text-xl font-bold">Скоро</h3>
        <ul className="mt-1 divide-y divide-edge">{near.map((r) => <Line key={r.supply.id} item={r} />)}</ul>
      </> : rows.length > 0 && <p className="mt-4 text-lg">Нищо от прочетеното не изтича скоро.</p>}
      {rest.length > 0 && <>
        <h3 className="mt-6 text-xl font-bold">Останалото</h3>
        <ul className="mt-1 divide-y divide-edge">{rest.map((r) => <Line key={r.supply.id} item={r} />)}</ul>
      </>}
      {supplies && missing.length > 0 && (
        <div className="mt-6 border-t border-edge pt-4" data-missing={missing.join(" ")}>
          <h3 className="text-xl font-bold">Не се чете</h3>
          <p className="mt-1 text-lg">{missing.map((k) => SUPPLY_LABEL[k]).join(", ")}.</p>
          <p className="mt-1 text-soft">{supplies.file === "ok" ? "Проверката на ops-scripts още не ги записва." : supplies.file === "missing" ? "На ops-scripts още няма проверка, която да ги записва." : "Файлът от проверката на ops-scripts е повреден."}</p>
        </div>
      )}
      {!!supplies?.rejected && <p className="mt-4 text-soft">Записи, които не се четат: <span className="num">{supplies.rejected}</span>.</p>}
    </section>
  );
}
