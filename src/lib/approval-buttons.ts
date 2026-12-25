/** Only the transport, not a chat message or model, can attest to a button press. */
export const BUTTON_SURFACES = ["nod", "openmausbot"] as const;
export type ButtonSurface = (typeof BUTTON_SURFACES)[number];
export type LinkState = { surface: ButtonSurface; expiresAt: number | null };
export type Button = { label: "Разреши" | "Откажи" | "По-късно"; data: string };
export type ButtonCard = { id: string; expiresAt: string; text: string; revision: string; version: string; buttons: Button[] };
export type CardList = { cards: ButtonCard[]; retired: string[]; complete: boolean; linked: boolean };
