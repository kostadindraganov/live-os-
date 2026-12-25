import type { Metadata } from "next";
import { SystemsList } from "@/components/systems-list";
import { requirePageSession } from "@/server/auth";

export const metadata: Metadata = { title: "Списък" };

export default async function SystemsPage() {
  await requirePageSession("/systems");
  return <SystemsList />;
}
