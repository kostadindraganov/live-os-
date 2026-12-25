import { connection } from "next/server";

export default async function NotFound() {
  await connection(); // Rendered per request, so its scripts get the CSP nonce.
  return (
    <main className="mx-auto max-w-xl px-6 py-24">
      <h1 className="text-4xl font-extrabold">Няма такава страница</h1>
      {/* eslint-disable-next-line @next/next/no-html-link-for-pages -- A 404 needs a full document navigation, not a second copy of the client router. */}
      <a href="/" className="mt-6 inline-flex min-h-12 items-center text-lg font-semibold underline underline-offset-4">Към картата</a>
    </main>
  );
}
