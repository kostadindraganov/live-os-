// Makes the key pair for approvals. The private line belongs in the Coolify environment and nowhere else.
import { generateKeyPairSync } from "node:crypto";

const { privateKey, publicKey } = generateKeyPairSync("ed25519");
const text = (key, type) => key.export({ format: "der", type }).toString("base64");
console.log(`LIVEOS_SIGNING_KEY=${text(privateKey, "pkcs8")}`);
console.log(`# Public key, for the program that carries decisions out:\n# ${text(publicKey, "spki")}`);
