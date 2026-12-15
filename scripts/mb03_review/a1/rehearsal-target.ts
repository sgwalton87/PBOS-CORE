import ids from "../../../pbos/genesis-state/a1-rehearsals.json";
import { a1Mode } from "../../../pbos/production-runtime/a1-rehearsals";

// Pin the host process at startup, never from an incoming request or a package.
// Preserve the original drill deployment when no explicit target is supplied.
export const attempt = process.env.PBOS_REHEARSAL_STORAGE_ID ?? ids.ack;
export const mode = a1Mode(attempt);
if (!mode) throw Error("A1_REHEARSAL_TARGET");
export const ackDrill = mode === "ack-drill";
