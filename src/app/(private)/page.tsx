import { Overview } from "@/components/overview";
import { requirePageSession } from "@/server/auth";

export default async function MapPage({ searchParams }: { searchParams: Promise<{ node?: string | string[] }> }) {
  const { node } = await searchParams;
  await requirePageSession(typeof node === "string" ? `/?node=${encodeURIComponent(node)}` : "/");
  return <Overview />;
}
