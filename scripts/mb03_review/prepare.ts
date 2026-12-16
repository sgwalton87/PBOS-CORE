/** Offline preparation. The private artifact file contains the exact UTF-8 upload body. */
import { readFileSync, writeFileSync } from "node:fs";
import { prepareHostedEvidence } from "../../pbos/master-builder/prepared-evidence";

const [, , input, output] = process.argv;
if (!input || !output || process.argv.length !== 4 || process.env.CLOUD_RUN_JOB !== "pbos-mb03-playbook-rehearsal") {
    throw Error("Expected rehearsal environment and input and output file names.");
}
const { body, ...metadata } = prepareHostedEvidence(JSON.parse(readFileSync(input, "utf8")));
writeFileSync(output, body, { flag: "wx", mode: 0o600 });
console.log(JSON.stringify(metadata));
