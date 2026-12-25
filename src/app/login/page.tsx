import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { Building, BuildingDefs } from "@/components/building";
import { LoginForm } from "@/components/login-form";
import { safeNextPath } from "@/lib/next-path";
import { readSession } from "@/server/auth";

export const metadata: Metadata = { title: "Вход" };

export default async function LoginPage({ searchParams }: { searchParams: Promise<{ next?: string | string[] }> }) {
  const next = safeNextPath((await searchParams).next);
  if (await readSession()) redirect(next);
  return (
    <main className="mx-auto grid min-h-dvh max-w-5xl content-center items-center gap-4 px-6 py-10 md:grid-cols-2 md:gap-16">
      <BuildingDefs />
      <div className="mx-auto w-52 md:w-full"><Building id="archestra" state="ok" active /></div>
      <div className="sheet w-full max-w-md p-6 max-md:mx-auto sm:p-8">
        <h1 className="text-5xl font-extrabold tracking-tight">Live OS</h1>
        <p className="mt-2 text-lg text-soft">Частно табло. Влиза само собственикът.</p>
        <LoginForm next={next} />
      </div>
    </main>
  );
}
