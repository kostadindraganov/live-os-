"use client";

import { useSearchParams } from "next/navigation";
import { type ReactNode, useEffect, useRef, useState } from "react";
import type { MessageView } from "@/lib/contract";
import { useTree } from "./live-store";

const PAGE = 10;
const field = "min-h-12 w-full min-w-0 rounded-xl border border-edge bg-white px-3 text-base";
const button = "min-h-12 font-semibold underline underline-offset-4 disabled:text-soft disabled:no-underline";

/** A local view of the bounded, already-scrubbed channel. Searches never leave the browser. */
export function ReadingList({ items, limited, render }: {
  items: MessageView[]; limited?: boolean; render: (item: MessageView, open?: () => void) => ReactNode;
}) {
  const { byId } = useTree();
  const [text, setText] = useState("");
  const [source, setSource] = useState("");
  const [level, setLevel] = useState("");
  const [start, setStart] = useState(0);
  const top = useRef<HTMLDivElement>(null);
  const entry = useSearchParams().get("entry");
  const previous = useRef(entry);
  useEffect(() => {
    if (entry !== previous.current) top.current?.focus();
    previous.current = entry;
  }, [entry]);
  const sources = [...new Set(items.map((item) => item.source))].sort((a, b) => a.localeCompare(b, "bg"));
  const q = text.trim().toLocaleLowerCase("bg");
  const filtered = items.filter((m) => (!source || m.source === source) && (!level || level === m.level) && (!q ||
    [m.title, m.body, m.source, m.nodeId && byId.get(m.nodeId)?.label].join(" ").toLocaleLowerCase("bg").includes(q)));
  const total = filtered.length;
  const last = Math.max(0, Math.ceil(total / PAGE) - 1) * PAGE;
  const offset = Math.min(start, last);
  const jump = (to: number) => { setStart(to); top.current?.focus(); top.current?.scrollIntoView({ block: "start" }); };
  const reset = (only = "") => { setText(""); setSource(only); setLevel(""); setStart(0); };
  const close = () => {
    if (window.history.state?.fromChannel) window.history.back();
    else window.history.replaceState(null, "", window.location.pathname);
  };
  const chosen = items.find((m) => m.id === entry);
  return <div className="mt-6 scroll-mt-20 outline-none" ref={top} tabIndex={-1}>
    {entry ? <>
      <button type="button" className={button} onClick={close}>← Към списъка</button>
      {chosen ? <div className="sheet px-4 sm:px-6">
        <ol>{render(chosen)}</ol>
        <button type="button" className={`${button} mb-3 text-left wrap-anywhere`} onClick={() => { reset(chosen.source); close(); }}>
          Всички от {chosen.source}
        </button>
      </div> : <p role="status">Записът не е сред последните получени съобщения.</p>}
    </> : <>
      <div className="grid min-w-0 gap-2 sm:grid-cols-[minmax(0,2fr)_minmax(0,1fr)_minmax(0,1fr)]">
        <input type="search" aria-label="Търси в съобщенията" placeholder="Заглавие, текст, система…" className={field} value={text}
          onChange={(e) => { setText(e.target.value); setStart(0); }} />
        <select aria-label="Източник" className={field} value={source} onChange={(e) => { setSource(e.target.value); setStart(0); }}>
          <option value="">Всички източници</option>
          {source && !sources.includes(source) && <option value={source}>{source}</option>}
          {sources.map((name) => <option key={name} value={name}>{name}</option>)}
        </select>
        <select aria-label="Ниво на съобщението" className={field} value={level} onChange={(e) => { setLevel(e.target.value); setStart(0); }}>
          <option value="">Всички нива</option><option value="blocked">Проблем</option><option value="attention">Внимание</option><option value="info">Информация</option>
        </select>
      </div>
      <div className="flex min-h-12 flex-wrap items-center justify-between gap-x-4">
        <p role="status" className="text-soft tabular-nums">{total ? `Показани: ${offset + 1}–${Math.min(offset + PAGE, total)} от ${total}` : "Няма съвпадения."}</p>
        {(text || source || level) && <button type="button" className={button} onClick={() => reset()}>Изчисти филтрите</button>}
      </div>
      {limited && <p className="mb-3 text-soft">Търсенето обхваща последните {items.length} различни съобщения.</p>}
      {total > 0 && <ol className="sheet divide-y divide-edge px-4 sm:px-6" start={offset + 1}>
        {filtered.slice(offset, offset + PAGE).map((item) => render(item, () => {
          window.history.pushState({ fromChannel: true }, "", `?entry=${encodeURIComponent(item.id)}`);
        }))}
      </ol>}
      {total > PAGE && <nav className="mt-2 flex flex-wrap items-center justify-between gap-x-3" aria-label="Страници със съобщения">
        <button type="button" disabled={offset === 0} className={button} onClick={() => jump(offset - PAGE)}>Предишна</button>
        <span className="tabular-nums">{1 + offset / PAGE} / {1 + last / PAGE}</span>
        <button type="button" disabled={offset === last} className={button} onClick={() => jump(offset + PAGE)}>Следваща</button>
      </nav>}
    </>}
  </div>;
}
