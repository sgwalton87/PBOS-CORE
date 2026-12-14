import assert from "node:assert/strict";

// Workflow concurrency serializes scheduled runs. Check actual start times so a
// delayed trigger does not start a second batch just across an hour boundary.
export function recentBatch(gh,repo,runId,now=Date.now()){
  assert(/^\d+$/.test(runId));
  const since=now-3600000;
  const endpoint="repos/"+repo+"/actions";
  const get=path=>JSON.parse(gh("api",endpoint+path));
  const history=get("/workflows/pbos-queue.yml/runs?event=schedule&per_page=100");
  const rows=history.workflow_runs;
  assert(Array.isArray(rows)&&rows.some(r=>String(r.id)===runId),"Schedule inventory incomplete");
  for(const row of rows){
    if(String(row.id)===runId||row.status==="queued"||row.status==="pending")continue;
    const start=Date.parse(row.run_started_at??row.created_at);
    assert(Number.isFinite(start));
    if(start<=since)continue;
    const data=get("/runs/"+row.id+"/jobs?filter=all&per_page=100");
    assert(data.total_count===data.jobs.length,"Job inventory incomplete");
    if(data.jobs.some(j=>j.name.startsWith("screens (")&&j.name.endsWith("/ build")&&j.conclusion!=="skipped"))return row.id;
  }
  return null;
}
