"use client";

import { ChevronRight } from "lucide-react";
import type { ReactNode } from "react";
import type { NodeView } from "@/lib/contract";
import { isActive, nodeStatusText, stateOf } from "@/lib/state";
import { useLive } from "./live-store";
import { NodeIcon } from "./tile";

export function NodeRow({ node, note, children, opener, onSelect, prefix }: { node: NodeView; prefix?: string; note?: string; children?: ReactNode; opener?: boolean; onSelect: (id: string) => void }) {
  const now = useLive((s) => s.now);
  const state = stateOf(node, now);
  const active = isActive(node, now);
  return (
    <li>
      <button
        type="button"
        data-row={opener ? node.id : undefined}
        onClick={() => onSelect(node.id)}
        className="-mx-4 flex min-h-12 w-[calc(100%+2rem)] items-center gap-4 rounded-xl px-4 py-3 text-left hover:bg-hollow"
      >
        <NodeIcon node={node} state={state} active={active} />
        <span className="min-w-0 flex-1">
          <span className="block font-semibold break-words">{node.label}</span>
          {node.mapHidden && <span className="block text-soft">Скрита от картата</span>}
          <span className="block text-soft">{prefix && `${prefix} · `}{note ?? (node.mapHidden && state === "unknown" ? "Скрита от картата" : nodeStatusText(node, now))}</span>
        </span>
        <ChevronRight aria-hidden="true" className="size-5 shrink-0 text-soft" />
      </button>
      {children}
    </li>
  );
}
