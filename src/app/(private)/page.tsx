import { getBriefing } from "@/server/briefing";
import { Overview } from "@/components/overview";
import { requirePageSession } from "@/server/auth";
import { getLatest } from "@/server/data";

export default async function MapPage({ searchParams }: { searchParams: Promise<{ node?: string | string[] }> }) {
  const { node } = await searchParams;
  await requirePageSession(typeof node === "string" ? `/?node=${encodeURIComponent(node)}` : "/");
  const [latest, briefing] = await Promise.all([getLatest(), getBriefing()]);
  return <Overview latest={latest} briefing={briefing} />;
}
