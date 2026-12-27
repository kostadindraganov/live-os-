/** Only these exact gateway aliases establish ownership. An sf- prefix is a discovery hint, not ownership. */
export const CODEDEN_GATEWAYS = new Map([
  ["sf-claude", "Claude Code"], ["sf-codex", "Codex"], ["sf-opencode", "OpenCode"],
  ["sf-cursor", "Cursor"], ["sf-agy", "agy"],
]);
