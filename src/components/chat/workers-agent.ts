import { AbstractAgent, type AgentStateMutation, type RunAgentInput, runHttpRequest, transformHttpEventStream } from "@ag-ui/client";
import { PROBLEM_KINDS, type Problem, type Target } from "@/lib/repair";

type About = ({ nodeId: string } | { problem: Target }) & { explain?: true };
/** The version of the problem that this very answer was about. Nothing else of the reply is trusted. */
export type Explained = Pick<Problem, "kind" | "id" | "incident" | "repairable">;
function explained(result: unknown): Explained | undefined {
  const p = (result as { problem?: Partial<Explained> } | null | undefined)?.problem;
  return p && PROBLEM_KINDS.includes(p.kind!) && typeof p.id === "string" && typeof p.incident === "string"
    ? { kind: p.kind!, id: p.id, incident: p.incident, repairable: p.repairable === true } : undefined;
}

/** The only transport the browser knows is our authenticated, same-origin endpoint. */
export class WorkersAgent extends AbstractAgent {
  private request = new AbortController();
  private readonly csrf: string;
  private readonly continued: boolean;
  private readonly remember?: (token: string) => void;
  private readonly about?: About;
  failure = "interrupted";

  constructor(threadId: string, csrf: string, continued: boolean, remember?: (token: string) => void,
    about?: About) {
    super({ threadId, debug: false });
    this.csrf = csrf;
    this.continued = continued;
    this.remember = remember;
    this.about = about;
  }

  override run(input: RunAgentInput) {
    const message = input.messages.at(-1);
    if (message?.role !== "user" || typeof message.content !== "string") throw new Error("text required");
    const { threadId, runId } = input;
    const body = JSON.stringify({ threadId, runId, text: this.about?.explain ? "" : message.content, continued: this.continued, ...this.about });
    const options = { credentials: "same-origin", redirect: "error", cache: "no-store", signal: this.request.signal } as const;
    const submit = (csrf: string) => {
      options.signal.throwIfAborted();
      this.failure = "interrupted";
      return fetch("/api/chat", {
        ...options, method: "POST", body,
        headers: { "Content-Type": "application/json", Accept: "text/event-stream", "x-liveos-csrf": csrf },
      });
    };
    return transformHttpEventStream(runHttpRequest(async () => {
      let response = await submit(this.csrf);
      if (response.status === 403) {
        // withSession refused this turn before the handler ran. Another tab may have signed in.
        // Refresh once, never retry a disconnect or an upstream error.
        this.failure = "403";
        await response.body?.cancel();
        const session = await fetch("/api/auth/session", options);
        if (!session.ok) {
          if (session.status === 401) this.failure = "401";
          await session.body?.cancel();
          throw new Error("session unavailable");
        }
        const token: unknown = (await session.json())?.csrfToken;
        if (typeof token !== "string" || !token) throw new Error("session unavailable");
        options.signal.throwIfAborted();
        this.remember?.(token);
        response = await submit(token);
      }
      if (!response.ok) {
        this.failure = String(response.status);
        if (response.status === 400) {
          const detail = await response.json().catch(() => null);
          if (detail?.error === "looks_like_key") this.failure = "looks_like_key";
        } else await response.body?.cancel();
        throw new Error("request refused");
      }
      return response;
    }));
  }

  override abortRun() {
    this.failure = "stopped";
    this.request.abort();
    super.abortRun();
  }

  async ask(text: string, receiving: () => void) {
    const id = crypto.randomUUID();
    this.addMessage({ id, role: "user", content: text });
    let answer = "";
    let completed = false;
    let problem: Explained | undefined;
    await this.runAgent({ runId: crypto.randomUUID() }, {
      onStepStartedEvent: () => { receiving(); },
      onTextMessageEndEvent: ({ textMessageBuffer }) => { answer = textMessageBuffer; },
      onRunFinishedEvent: ({ outcome, event }) => { completed = outcome === "success"; problem = explained(event.result); },
      onRunErrorEvent: ({ event }) => { this.failure = event.code ?? "interrupted"; },
      // Refusals are handled in the conversation. Don't also log them as uncaught SDK errors.
      onRunFailed: (): AgentStateMutation => ({ stopPropagation: true }),
    });
    if (!completed || !answer || this.request.signal.aborted) throw new Error("not completed");
    return { answer, problem };
  }
}
