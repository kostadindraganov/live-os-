/** The small, scrubbed view of a visit. No event bodies, approval digests or raw task documents. */
export interface BriefRow { label: string; time: string; nodeId?: string }
export interface BriefGroup {
  title: string;
  rows: BriefRow[];
  path?: string;
  limited?: boolean;
}
export interface Briefing {
  since: number | null;
  opened: number | null;
  at: number;
  lead: string;
  groups: BriefGroup[];
  diagnosis: { at: string; healthy: number; critical: number; unconfirmed: number; stale: number; stopped: number; limited: boolean } | null;
  sources: { changes: string | null; approvals: string | null; board: string | null };
  missing: string[];
  work: { at: string; origin: "board" | "notify"; partial: boolean; rows: StalledTask[] } | null;
}

export interface StalledTask {
  id: string;
  title: string;
  owner?: string;
  waitingFor?: string;
  since: string;
  state: "working" | "waiting";
}
