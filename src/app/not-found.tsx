import Link from "next/link";
import { connection } from "next/server";

export default async function NotFound() {
  await connection(); // Rendered per request, so its scripts get the CSP nonce.
  return (
    <main className="mx-auto max-w-xl px-6 py-24">
      <h1 className="text-4xl font-extrabold">Няма такава страница</h1>
      <Link href="/" className="mt-6 inline-flex min-h-12 items-center text-lg font-semibold text-cobalt underline underline-offset-4">Към картата</Link>
    </main>
  );
}
