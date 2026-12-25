export const SURFACES = { alarms: "Аларми", nod: "Nod", openmausbot: "OpenMausBot" } as const;
export type Surface = keyof typeof SURFACES;
export const isSurface = (s: string): s is Surface => Object.hasOwn(SURFACES, s);
