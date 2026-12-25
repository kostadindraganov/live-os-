import type { NodeView } from "./contract";
import { type Tree, stateOf, topAncestor } from "./state";

export const where = (tree: Tree, node: NodeView) => {
  const top = topAncestor(tree, node.id);
  return top && top.id !== node.id ? `${top.label}. ` : "";
};

export const blockedNote = (tree: Tree, node: NodeView, now: number) => {
  const count = [...tree.byId.values()].filter((n) => n.cause?.root === node.id && stateOf(n, now) === "affected").length;
  const back = node.reminder ? `Напомняне${node.reminder === "changed" ? ", причината е друга" : ""}. ` : "";
  return `${back}${where(tree, node)}${node.blockedReason ?? "Има проблем, без посочена причина."}${count ? ` Засегнати: ${count}.` : ""}`;
};
