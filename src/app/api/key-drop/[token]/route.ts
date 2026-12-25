import { NextResponse } from "next/server";
import { isSameOrigin } from "@/server/auth";
import { keyDrop, keyDropTokenOk } from "@/server/key-drop";

export const dynamic = "force-dynamic";

/** Accepts the one dropped key. Answers with a plain page, never echoes a value. */
export async function POST(request: Request, { params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  if (!keyDropTokenOk(token) || !isSameOrigin(request)) {
    return new NextResponse("Not found", { status: 404, headers: { "Cache-Control": "private, no-store" } });
  }
  const form = await request.formData().catch(() => null);
  const secret = form?.get("key");
  const ok = typeof secret === "string" && keyDrop().drop(secret.trim());
  const body = ok
    ? "Прието. Мостът ще вземе ключа сам. Затвори тази страница."
    : "Не е прието: формата вече е ползвана или ключът не е една дума.";
  return new NextResponse(body, {
    status: ok ? 200 : 409,
    headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "private, no-store" },
  });
}
