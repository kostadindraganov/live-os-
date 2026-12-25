"use client";

import { ArrowRight, Eye, EyeOff, Info } from "lucide-react";
import { useRef, useState } from "react";

const minutes = (seconds: number) => {
  const n = Math.max(1, Math.ceil(seconds / 60));
  return n === 1 ? "1 минута" : `${n} минути`;
};

export function LoginForm({ next }: { next: string }) {
  const [password, setPassword] = useState("");
  const [visible, setVisible] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const input = useRef<HTMLInputElement>(null);

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!password) {
      setError("Напиши паролата.");
      input.current?.focus();
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const response = await fetch("/api/auth/login", {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-liveos-login": "1" },
        body: JSON.stringify({ password }),
      });
      if (response.ok) return window.location.assign(next);
      const body = (await response.json().catch(() => ({}))) as { retryAfter?: number };
      setError(
        response.status === 401 ? "Паролата не е вярна."
        : response.status === 429 ? `Твърде много опити. Опитай пак след ${minutes(body.retryAfter ?? 900)}.`
        : response.status === 403 ? "Адресът на сайта не съвпада с настройката му. Входът е спрян."
        : "Входът не успя. Опитай пак.",
      );
    } catch {
      setError("Няма връзка със сайта. Провери интернета и опитай пак.");
    }
    setBusy(false);
    input.current?.focus();
  };

  return (
    <form onSubmit={submit} noValidate className="mt-8">
      <label htmlFor="password" className="text-lg font-semibold">Парола</label>
      <div className="mt-2 flex rounded-xl border-2 border-edge bg-white focus-within:border-cobalt">
        <input
          id="password" ref={input} type={visible ? "text" : "password"} autoComplete="current-password" maxLength={512}
          value={password} onChange={(e) => setPassword(e.target.value)}
          aria-invalid={error !== null} aria-describedby="login-error"
          className="min-h-14 min-w-0 flex-1 rounded-xl bg-transparent px-4 text-xl outline-none"
        />
        <button type="button" onClick={() => setVisible(!visible)} aria-pressed={visible} className="grid size-14 place-items-center">
          {visible ? <EyeOff aria-hidden="true" className="size-6" /> : <Eye aria-hidden="true" className="size-6" />}
          <span className="sr-only">Покажи паролата</span>
        </button>
      </div>
      <p id="login-error" role="alert" className="mt-3 flex min-h-7 items-start gap-2 text-lg">
        {error && <><Info aria-hidden="true" className="mt-0.5 size-6 shrink-0" /> {error}</>}
      </p>
      <button type="submit" disabled={busy} className="mt-3 flex min-h-14 w-full items-center justify-center gap-2 rounded-xl bg-cobalt px-6 text-xl font-bold text-white hover:bg-ink disabled:opacity-70">
        {busy ? "Влизане…" : "Влез"} <ArrowRight aria-hidden="true" className="size-6" />
      </button>
    </form>
  );
}
