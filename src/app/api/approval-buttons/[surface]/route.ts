import { apiJson } from "@/server/auth";
import { authenticate, handleButtons, transport } from "@/server/approval-buttons";

/** Machine endpoint for attested, private, native user interactions only. No cookie authority. */
export async function POST(request: Request, { params }: { params: Promise<{ surface: string }> }) {
  const t = transport((await params).surface);
  const length = Number(request.headers.get("content-length"));
  if (!t || request.headers.has("cookie") || request.headers.has("origin") || request.headers.has("sec-fetch-site")) {
    return apiJson({}, { status: 401 });
  }
  if (!(length > 0 && length <= 2048) || request.headers.get("content-type") !== "application/json") return apiJson({}, { status: 400 });
  const event = authenticate(t, await request.text(), request.headers.get("x-liveos-native-proof"));
  if (!event) return apiJson({}, { status: 401 });
  const outcome = await handleButtons(t, event);
  return apiJson(outcome.body, { status: outcome.status });
}
