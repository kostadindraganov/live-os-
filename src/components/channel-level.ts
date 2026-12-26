import {
  BellRing, CircleCheck, FileText, GraduationCap, History, Info, KeyRound, type LucideIcon, OctagonX, SquareTerminal, Stethoscope, TriangleAlert,
} from "lucide-react";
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

/** Colour, shape and a word for each message. */
export const LOOK: Record<MessageLook, { Icon: LucideIcon; color: string; pill: string; label: string }> = {
  alarm: { Icon: OctagonX, color: SIGN.red, pill: PILL.red, label: "Проблем" },
  warning: { Icon: TriangleAlert, color: SIGN.yellow, pill: PILL.yellow, label: "Внимание" },
  fixed: { Icon: CircleCheck, color: SIGN.green, pill: PILL.green, label: "Оправено" },
  past: { Icon: History, color: SIGN.grey, pill: PILL.grey, label: "Минало" },
  request: { Icon: KeyRound, color: SIGN.grey, pill: PILL.grey, label: "Заявка" },
  report: { ...CHANNEL.reports, pill: "bg-[#e0f0fa] text-[#0f4a70]", label: "Доклад" },
  lesson: { ...CHANNEL.learning, pill: "bg-[#eee8fa] text-[#4a2d8c]", label: "Урок" },
  note: { Icon: Info, color: SIGN.grey, pill: PILL.grey, label: "Съобщение" },
};
export const wordFor = (look: MessageLook, channel: ChannelId) => (look === "alarm" && channel === "alerts" ? "Аларма" : LOOK[look].label);
