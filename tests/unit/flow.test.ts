import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { ARRIVES, BODY_DASH, BODY_SHIFT, FLOW_FROM, FLOW_MS, FLOW_TO, HEAD_DASH, HEAD_SHIFT, TAIL_DASH, receivers } from "@/lib/flow";

it("both maps draw the same stream: the numbers in the styles are those of the code", () => {
  const css = readFileSync("src/app/globals.css", "utf8");
  expect(css).toContain(`.flow-tail { stroke-dasharray: ${TAIL_DASH}; stroke-dashoffset: ${FLOW_FROM}; }`);
  expect(css).toContain(`.flow-head { stroke-dasharray: ${HEAD_DASH}; stroke-dashoffset: ${FLOW_FROM + HEAD_SHIFT}; }`);
  expect(css).toContain(`.flow-body { stroke-dasharray: ${BODY_DASH}; stroke-dashoffset: ${FLOW_FROM + BODY_SHIFT}; }`);
  expect(css).toContain(`from { stroke-dashoffset: ${FLOW_FROM + BODY_SHIFT}; } to { stroke-dashoffset: ${FLOW_TO + BODY_SHIFT}; }`);
  expect(css).toContain(`from { stroke-dashoffset: ${FLOW_FROM}; } to { stroke-dashoffset: ${FLOW_TO}; }`);
  expect(css).toContain(`from { stroke-dashoffset: ${FLOW_FROM + HEAD_SHIFT}; } to { stroke-dashoffset: ${FLOW_TO + HEAD_SHIFT}; }`);
  expect(css).toContain(`animation: flow ${FLOW_MS / 1000}s linear 1`);
  expect(css).toContain(`animation-delay: ${((FLOW_MS * ARRIVES) / 1000).toFixed(2)}s`);
});

it("only the end of a road with traffic receives", () => {
  expect([...receivers([{ to: "brain", live: true }, { to: "baalda", live: false }])]).toEqual(["brain"]);
});
