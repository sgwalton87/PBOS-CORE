// Public keys are raw Ed25519, passed only by the reviewed verifier.
const { createPublicKey, verify } = require("node:crypto");
const { readFileSync } = require("node:fs");
const { key, message, signature } = JSON.parse(readFileSync(0, "utf8"));
const publicKey = createPublicKey({
    key: { kty: "OKP", crv: "Ed25519", x: Buffer.from(key, "hex").toString("base64url") },
    format: "jwk",
});
process.exitCode = verify(null, Buffer.from(message), publicKey, Buffer.from(signature, "hex")) ? 0 : 1;
