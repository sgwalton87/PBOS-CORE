"""Provider fixtures only. Exercise the real rollout, comparison and single-write code."""
import copy
import json
import sys
import unittest
from pathlib import Path
from unittest.mock import Mock, patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import a1_disabled_rollout as a
import rehearsal_controller_rollout as cli

CORE = "b" * 40
RAW = dict(nonce="3b75d694-705a-482d-b210-1252b93f085b", approvalSlot="11",
           controllerDbVersion="2", githubReadVersion="3")
PUB = dict(sourceCommit=CORE, runId="10001", image=a.t.checked_image("sha256:" + "2" * 64))
PROJECTION = dict(inertEtag="initial", inertTaskSha="a"*64, inertJobTemplateSha="b"*64,
                  armedTaskSha="c"*64, armedJobTemplateSha="d"*64)


def template(v2):
    source, key, version = ("valueSource","secret","version") if v2 else ("valueFrom","name","key")
    task = {"containers":[{"image":"prior", "args":["--recover-plan-ready"], "env":[
        {"name":"PBOS_MISSION_EXECUTION_APPROVED","value":"false"},
        {"name":a.ACCOUNT_ENV,"value":a.SHARED},
        {"name":a.DIRECT,source:{"secretKeyRef":{key:"old",version:"1"}}},
        {"name":a.DB,source:{"secretKeyRef":{key:"mb03-execution-neon",version:"latest"}}}
    ]}], "maxRetries":0, "volumes":[{"name":n,("gcs" if v2 else "csi"):{}}
                                    for n in sorted(a.MOUNTS)]}
    task["serviceAccount" if v2 else "serviceAccountName"]=a.SHARED
    return {"template":task if v2 else {"spec":task},"taskCount":1}


class Rollout(unittest.TestCase):
    def setUp(self):
        self.v1={"metadata":{"name":a.JOB,"namespace":"211508256780","resourceVersion":"rv",
                  "labels":{"cloud.googleapis.com/location":"us-west1"},"uid":a.P["UID"],"generation":52},
                 "spec":{"template":{"spec":template(False)}},
                 "status":{"observedGeneration":52,"conditions":[{"type":"Ready","status":"True"}],
                  "executionCount":34,"latestCreatedExecution":{"name":a.LATEST,"completionStatus":"EXECUTION_FAILED"}}}
        self.v2={"uid":a.P["UID"],"generation":"52","observedGeneration":"52","executionCount":34,
                 "latestCreatedExecution":{"name":a.LATEST},"terminalCondition":{"state":"CONDITION_SUCCEEDED"},
                 "etag":"initial","template":template(True)}
        self.history={"id":"prior"}
        self.writes=[]
        self.calls=[]
        self.lost=False
        self.confirm=Mock()
        self.project=Mock(return_value=PROJECTION)
        self.verify=Mock(side_effect=lambda msg: ({k:v for k,v in PROJECTION.items() if k.startswith("armed")}
                         if "readback" in msg else dict(PROJECTION,boundarySha256="e"*64)))
        for obj,key,val in [(a,"BASE",a.t.checksum(self.v1["spec"])),
                            (a.t,"REHEARSAL_EXECUTION_SHA",a.t.checksum(self.history))]:
            ctx=patch.object(obj,key,val)
            ctx.start()
            self.addCleanup(ctx.stop)

    def provider(self, method, path, body=None):
        self.calls.append((method,path))
        ep=a.P["ENDPOINT"]
        if method=="GET":
            return copy.deepcopy({ep:self.v1,a.V2:self.v2,
                ep.rsplit("/jobs/",1)[0]+"/executions/"+a.LATEST:self.history}[path])
        self.assertEqual(method,"PUT")
        self.assertEqual(body["metadata"]["resourceVersion"],"rv")
        if path==ep+"?dryRun=all":
            return copy.deepcopy(body)
        self.assertEqual(path,ep)
        self.writes.append(body)
        self.v1["spec"]=copy.deepcopy(body["spec"])
        gen=self.v1["metadata"]["generation"]+1
        self.v1["metadata"]["generation"]=self.v1["status"]["observedGeneration"]=gen
        self.v2.update(generation=str(gen),observedGeneration=str(gen),etag="updated")
        v2task=self.v2["template"]["template"]
        v2task["serviceAccount"]=a.ACCOUNT
        v2task["containers"][0]["env"][1]["value"]=a.ACCOUNT
        if self.lost:
            raise OSError("ack missing")
        return {}

    def run_plan(self, sha="", activation=False, raw=None):
        data = {"boundary":{},"gateAComment":10} if activation else RAW
        return a.run("apply" if sha else "plan",CORE,sha,json.dumps(raw or data),PUB,self.provider,
                     self.confirm,activation=activation,project=self.project,verify=self.verify,pause=lambda _:None)

    def test_disabled_apply_preserves_state_and_never_dispatches(self):
        plan=self.run_plan()
        self.assertFalse(self.writes)
        self.assertIn("disabled",plan["requiredApprovalComment"])
        self.lost=True
        receipt=self.run_plan(plan["planSha256"])
        self.assertEqual((receipt["generation"],receipt["executionCount"]),(53,34))
        self.confirm.assert_called_once()
        self.assertEqual(len(self.writes),1)
        spec=self.writes[0]["spec"]["template"]["spec"]
        self.assertEqual(spec["parallelism"],1)
        task=spec["template"]["spec"]
        self.assertTrue(all(v["csi"]["readOnly"] for v in task["volumes"]))
        env={v["name"]:v for v in task["containers"][0]["env"]}
        self.assertNotIn(a.DIRECT,env)
        self.assertEqual(len(env),10)
        self.assertEqual(task["serviceAccountName"],"pbos-mb03-a1-controller@pbos-genesis-staging.iam.gserviceaccount.com")
        self.assertEqual(env[a.ACCOUNT_ENV]["value"],task["serviceAccountName"])
        projected=self.project.call_args_list[0].args[0]["template"]["template"]
        self.assertEqual(projected["serviceAccount"],task["serviceAccountName"])
        self.assertEqual(projected["containers"][0]["env"][1],env[a.ACCOUNT_ENV])
        self.assertEqual(env["PBOS_MISSION_EXECUTION_APPROVED"]["value"],"false")
        self.assertEqual(env[a.DB]["valueFrom"]["secretKeyRef"]["key"],"1")
        self.assertEqual(env["PBOS_FORWARD_IMAGE_BUILD_RUN_ID"]["value"],PUB["runId"])
        self.assertTrue(all(m in ("GET","PUT") for m,_ in self.calls))

    def test_identity_drift_stops_before_preview_or_activation(self):
        for version in (1,2):
            for generation in (52,53):
                for change in ("account","literal","duplicate","both"):
                    with self.subTest(version=version,generation=generation,change=change):
                        task=template(version==2)["template"]
                        if version==1:
                            task=task["spec"]
                        field="serviceAccount" if version==2 else "serviceAccountName"
                        env=task["containers"][0]["env"]
                        task[field]=env[1]["value"]=a.SHARED if generation==52 else a.ACCOUNT
                        wrong=a.ACCOUNT if generation==52 else a.SHARED
                        if change in ("account","both"):
                            task[field]=wrong
                        if change in ("literal","both"):
                            env[1]["value"]=wrong
                        if change=="duplicate":
                            env.append(dict(env[1]))
                        with self.assertRaisesRegex(ValueError,"identity drift"):
                            a.check_identity(task,generation,v2=version==2)

    def test_stale_plan_or_changed_binding_cannot_write(self):
        plan=self.run_plan()
        for changed in ({"serviceAccount":a.SHARED},{"network":"unreviewed"},{"approvalSlot":"12"},{"approvalSlot":"5"},{"nonce":"wrong"},{"controllerDbVersion":"latest"},
                        {"githubReadVersion":"0"},{"token":"unexpected"}):
            with self.assertRaises(ValueError):
                self.run_plan(plan["planSha256"],raw={**RAW,**changed})
        self.assertFalse(self.writes)

    def test_reject_duplicate_or_missing_inputs(self):
        for raw in ('{"nonce":"a","nonce":"b"}','{}','[]'):
            with self.assertRaises(ValueError):
                a.bindings(raw,PUB)

    def test_no_write_on_late_drift(self):
        plan=self.run_plan()
        self.confirm.side_effect=lambda:self.v1["status"].update(executionCount=35)
        with self.assertRaises(ValueError):
            self.run_plan(plan["planSha256"])
        self.assertFalse(self.writes)

    def test_armed_changes_only_flag_and_entrypoint(self):
        self.run_plan(self.run_plan()["planSha256"])
        spec=copy.deepcopy(self.v1["spec"])
        plan=self.run_plan(activation=True)
        self.assertIn("Gate A activation",plan["requiredApprovalComment"])
        result=self.run_plan(plan["planSha256"],True)
        self.assertFalse(result["dispatchAuthorized"])
        self.assertEqual(result["generation"],54)
        c=a.P["container"](spec)
        c["args"][-1]="--forward-continuation"
        c["env"][0]["value"]="true"
        self.assertEqual(spec,self.v1["spec"])

    def test_gate_a_withdrawn_between_plan_and_write(self):
        self.run_plan(self.run_plan()["planSha256"])
        plan=self.run_plan(activation=True)
        self.verify.side_effect=[dict(PROJECTION,boundarySha256="e"*64), ValueError("decision changed")]
        with self.assertRaisesRegex(ValueError,"decision changed"):
            self.run_plan(plan["planSha256"],True)
        self.assertEqual(len(self.writes),1)

    def test_history_mismatch_stops_before_preview(self):
        self.history["id"]="other"
        with self.assertRaises(ValueError):
            self.run_plan()
        self.assertTrue(all(m=="GET" for m,_ in self.calls))

    def test_wrong_publication_source_prevents_lookup(self):
        lookup=Mock()
        with self.assertRaises(ValueError):
            cli.a1_release("plan","99",CORE,"f"*40,"10001","",json.dumps(RAW),reader=lookup)
        lookup.assert_not_called()

    def test_readback_rejects_changed_template_after_one_write(self):
        plan=self.run_plan()
        self.project.side_effect=[PROJECTION,dict(PROJECTION,armedTaskSha="0"*64)]
        with self.assertRaisesRegex(ValueError,"post-write drift"):
            self.run_plan(plan["planSha256"])
        self.assertEqual(len(self.writes),1)

    def test_protected_review_cannot_cross_phases(self):
        rid="81"
        sha="a"*64
        link=f"repos/{cli.REPO}/actions/runs/{rid}"
        review={"user":{"id":cli.REVIEWER},"state":"approved","environments":[{"name":cli.ENVIRONMENT}],
                "comment":a.approval_text(sha,False)}
        responses={link:dict(id=int(rid),run_attempt=1,head_sha=CORE,head_branch="main",
                            event="workflow_dispatch",path=cli.WORKFLOW,repository={"full_name":cli.REPO},
                            actor={"id":cli.OWNER_ID},status="in_progress"),
                   f"repos/{cli.REPO}/git/ref/heads/main":{"object":{"sha":CORE}},link+"/approvals":[review]}
        api=responses.__getitem__
        with self.assertRaises(ValueError):
            cli.check_run_scope(rid,CORE,sha,api,53,activation=True)
        review["comment"]=a.approval_text(sha,True)
        cli.check_run_scope(rid,CORE,sha,api,53,activation=True)
        with self.assertRaises(ValueError):
            cli.check_run_scope(rid,CORE,sha,api,52,disabled=True)
