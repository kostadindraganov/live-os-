import { AbstractAgent, type RunAgentInput, runHttpRequest, transformHttpEventStream } from "@ag-ui/client";

/** The only transport the browser knows is our authenticated, same-origin endpoint. */
export class WorkersAgent extends AbstractAgent {
  private request = new AbortController();
  private readonly csrf: string;
  private readonly continued: boolean;
  failure = "interrupted";

  constructor(threadId: string, csrf: string, continued: boolean) {
    super({ threadId, debug: false });
    this.csrf = csrf;
    this.continued = continued;
  }

  override run(input: RunAgentInput) {
    const message = input.messages.at(-1);
    if (message?.role !== "user" || typeof message.content !== "string") throw new Error("text required");
    const { threadId, runId } = input;
    return transformHttpEventStream(runHttpRequest(async () => {
      const response = await fetch("/api/chat", {
        method: "POST", credentials: "same-origin", redirect: "error", cache: "no-store",
        headers: { "Content-Type": "application/json", Accept: "text/event-stream", "x-liveos-csrf": this.csrf },
        body: JSON.stringify({ threadId, runId, text: message.content, continued: this.continued }),
        signal: this.request.signal,
      });
      if (!response.ok) {
        this.failure = String(response.status);
        await response.body?.cancel();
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
    await this.runAgent({ runId: crypto.randomUUID() }, {
      onStepStartedEvent: () => { receiving(); },
      onTextMessageEndEvent: ({ textMessageBuffer }) => { answer = textMessageBuffer; },
      onRunFinishedEvent: ({ outcome }) => { completed = outcome === "success"; },
      onRunErrorEvent: ({ event }) => { this.failure = event.code ?? "interrupted"; },
    });
    if (!completed || !answer || this.request.signal.aborted) throw new Error("not completed");
    return answer;
  }
}
