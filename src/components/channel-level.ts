import { BellRing, FileText, GraduationCap, SquareTerminal, Stethoscope, type LucideIcon } from "lucide-react";
import type { ChannelId } from "@/lib/contract";
import type { MessageLook } from "@/lib/message";

/** The sign of each channel, the same in the navigation, on the first screen and in the channel. None is red, green or yellow: those say how things are. */
export const CHANNEL: Record<ChannelId, { Icon: LucideIcon; color: string }> = {
  alerts: { Icon: BellRing, color: "#a53fb8" },
  reports: { Icon: FileText, color: "#2485c4" },
  learning: { Icon: GraduationCap, color: "#7c55c7" },
  scripts: { Icon: SquareTerminal, color: "#138da0" },
  diagnostics: { Icon: Stethoscope, color: "#4a6c96" },
};

export const PILL = {
  red: "bg-blocked-wash text-blocked-deep", yellow: "bg-[#fff2bf] text-ink", green: "bg-[#def3e7] text-[#0a4f32]", grey: "bg-hollow text-ink",
};
export const SIGN = { red: "#c4162a", yellow: "#e0ae00", green: "#1f8a5b", grey: "#6b7a94" };

/** The map preview needs the labels, not the full feed's message icons and pills. */
const WORD: Record<MessageLook, string> = {
  alarm: "Проблем", warning: "Внимание", fixed: "Оправено", past: "Минало",
  request: "Заявка", report: "Доклад", lesson: "Урок", note: "Съобщение",
};
export const wordFor = (look: MessageLook, channel: ChannelId) => (look === "alarm" && channel === "alerts" ? "Аларма" : WORD[look]);
