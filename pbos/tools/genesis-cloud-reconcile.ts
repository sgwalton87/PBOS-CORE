// Compare a planner snapshot with an ID/status-only export. Historical entries
// remain outside the active queue. No operator, grant or approval is imported.
import {createHash} from "node:crypto";
import {readFileSync} from "node:fs";
import {join} from "node:path";
import {GenesisStateRepository} from "../genesis-state";
import {GovernedMissionQueue} from "../production-runtime";

const [root, legacyPath] = process.argv.slice(2);
const path = join(root, "genesis-state.json");
const receipt = JSON.parse(readFileSync(join(root,"receipt.json"),"utf8"));
const digest = (file: string) => createHash("sha256").update(readFileSync(file)).digest("hex");
if (receipt.mode !== "planning-only" || receipt.systemId !== "PLAYBOOK-SYSTEM-001" ||
    receipt.repository !== "sgwalton87/playbook-platform" || digest(path) !== receipt.stateSha256)
    throw new Error("Unexpected or changed planning snapshot");
const state = new GenesisStateRepository(path);
const queue = state.missionQueue(receipt.systemId);
const planner = new GovernedMissionQueue();
if (state.sessions().length || state.productionRuns().length || !queue.length ||
    queue.length !== receipt.count || planner.next(queue)?.missionId !== receipt.next?.id)
    throw new Error("Genesis snapshot does not match bootstrap receipt");
const current = new Map(queue.map(item => [item.missionId,item.status]));
const legacy: Record<string,string> = JSON.parse(readFileSync(legacyPath,"utf8"));
if (!legacy || Array.isArray(legacy) || typeof legacy !== "object" || !Object.keys(legacy).length ||
    Object.entries(legacy).some(([id,status]) => !/^[a-z0-9-]+$/.test(id) ||
        typeof status !== "string" || !["COMPLETE","ACTIVE","ELIGIBLE","BLOCKED","QUEUED"].includes(status)))
    throw new Error("Expected historical mission IDs and statuses only");
const historicalOnly = Object.entries(legacy).filter(([id]) => !current.has(id));
const newOnly = [...current.keys()].filter(id => !Object.hasOwn(legacy,id));
const changed = [...current].filter(([id,status]) => Object.hasOwn(legacy,id) && legacy[id] !== status)
    .map(([id,status]) => ({id,previous:legacy[id],current:status}));
if (digest(path) !== receipt.stateSha256) throw new Error("Snapshot changed during reconciliation");
console.log(JSON.stringify({
    revision:receipt.revision,stateSha256:receipt.stateSha256,legacyIndexSha256:digest(legacyPath),
    legacyCount:Object.keys(legacy).length,currentCount:queue.length,
    unchanged:queue.length-newOnly.length-changed.length,changed,newOnly,
    historicalOnlyCount:historicalOnly.length, historicalOnly:Object.fromEntries(historicalOnly),
    eligibleRequiringApproval:queue.filter(x=>x.status==="ELIGIBLE" && x.approvalRequired).length,
    executionAuthorized:false
},null,2));
