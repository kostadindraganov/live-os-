import { createHash, createPrivateKey, createPublicKey, sign } from "node:crypto";

/** Reads the Ed25519 key from the settings: base64 of its PKCS#8 form. Throws on anything else. */
export function readSigningKey(value: string) {
  const key = createPrivateKey({ key: Buffer.from(value, "base64"), format: "der", type: "pkcs8" });
  if (key.asymmetricKeyType !== "ed25519") throw new Error("not an Ed25519 key");
  return key;
}

const part = (value: object) => Buffer.from(JSON.stringify(value)).toString("base64url");

/**
 * Signs decisions as a compact JWS (EdDSA). Whoever carries one out needs only the public key,
 * so no copy of a database, a feed or a message can invent a "yes".
 */
export class Signer {
  private readonly key: ReturnType<typeof readSigningKey>;
  private readonly keyId: string;

  constructor(value: string) {
    this.key = readSigningKey(value);
    const publicKey = createPublicKey(this.key).export({ format: "der", type: "spki" });
    this.keyId = createHash("sha256").update(publicKey).digest("hex").slice(0, 16);
  }

  sign(payload: object): string {
    const text = `${part({ alg: "EdDSA", typ: "liveos-decision+jwt", kid: this.keyId })}.${part(payload)}`;
    return `${text}.${sign(null, Buffer.from(text), this.key).toString("base64url")}`;
  }
}
