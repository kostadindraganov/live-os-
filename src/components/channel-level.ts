import { Info, OctagonX, TriangleAlert } from "lucide-react";

/** Shared with the overview without importing the entire channel. */
export const LEVEL = {
  blocked: { Icon: OctagonX, tone: "text-blocked", label: "Проблем" },
  attention: { Icon: TriangleAlert, tone: "text-ink", label: "Внимание" },
  info: { Icon: Info, tone: "text-soft", label: "Съобщение" },
};
