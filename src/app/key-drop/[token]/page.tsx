import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { keyDrop, keyDropTokenOk } from "@/server/key-drop";

export const metadata: Metadata = { title: "Ключ за моста", robots: { index: false, follow: false } };
export const dynamic = "force-dynamic";

export default async function KeyDropPage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  if (!keyDropTokenOk(token)) notFound();
  const waiting = keyDrop().waiting();
  return (
    <main className="mx-auto grid min-h-dvh max-w-md content-center px-6 py-10">
      <h1 className="text-3xl font-extrabold tracking-tight">Ключ за live-os-bridge</h1>
      <p className="mt-2 text-soft">
        Еднократна форма. Постави ключа, изпрати веднъж. Мостът го взима сам и записът се трие.
      </p>
      {waiting ? (
        <p className="mt-6 font-semibold">Ключът вече е приет и чака моста. Формата е затворена.</p>
      ) : (
        <form method="post" action={`/api/key-drop/${encodeURIComponent(token)}`} className="mt-6 grid gap-3">
          <label className="grid gap-1 font-semibold">
            API ключ
            <input name="key" type="password" required autoComplete="off" spellCheck={false}
              className="rounded-xl border border-edge bg-white px-4 py-3 font-mono text-sm" />
          </label>
          <button type="submit" className="rounded-xl bg-ink px-4 py-3 font-bold text-white">
            Изпрати веднъж
          </button>
        </form>
      )}
    </main>
  );
}
