"use client";

import type { Briefing } from "@/lib/briefing";
import type { LatestView } from "@/lib/contract";
import { Latest } from "./latest";
import { Stalled } from "./stalled";
import { SuppliesRow } from "./supplies";

/** Below the map: downloaded after the map itself, so the first screen opens light. */
export function BelowMap({ latest, report, offline, onSupplies }: {
  latest: LatestView; report: Briefing | null; offline: boolean; onSupplies: () => void;
}) {
  return <>
    {report && <Stalled report={report} offline={offline} />}
    <Latest initial={latest} />
    <SuppliesRow onOpen={onSupplies} />
  </>;
}
