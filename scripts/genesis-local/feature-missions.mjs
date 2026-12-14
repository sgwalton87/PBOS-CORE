// Evidence links only. Never write a mission status from a production bundle match.
const links=[
  ["ARCH-10", ["Protect private inbox and support responses"], "Check cache headers and error messages for authorized and denied requests."],
  ["CSR-04", ["Retry incomplete Transcript reads"], "Interrupt each academic source and verify recovery without resubmission."],
  ["ARCH-05", ["Keep summary drafts after conflicting saves"], "Exercise competing signed-in edits and owner changes."],
  ["ARCH-09", ["Expire open issuer confirmations"], "Verify expiry in an assigned issuer session."],
  ["CSR-06", ["Validate Record downloads before saving"], "Check owner-only exports and manual saving on a phone."],
  ["PHASE-01", ["Renew recovery checks after interrupted requests"], "Verify production mail delivery and interrupted recovery."],
  ["ARCH-03", ["Recover network suggestions on reconnect"], "Verify reconnection and revoked access on two devices."],
  ["CSR-05", ["Prevent duplicate saves after reopening a draft"], "Check interrupted saves and receipts on a designated test account."],

  ["ARCH-10",["Limit learner forms to eligible accounts"],"Verify an eligible learner and a partner after deployment."],
  ["ARCH-02",["Honor withdrawn support access"],"Confirm denied reads and requests after withdrawal for both parties."],
  ["CSR-04",["Exclude unearned course credit"],"Compare the same course history across academic, Record and portfolio views."],
  ["ARCH-03", ["Authorized network suggestions","Correct network helper counts and task permissions"], "Confirm real account counts and scope changes across devices."],
  ["CSR-04", ["Preserve unknown credits and A–G totals","Align Transcript with Playbook dashboards"], "Verify all academic consumers with incomplete transcripts."],
  ["ARCH-05", ["Confirmed profile edits"], "Verify deployed revisions, retries and competing sessions."],
  ["ARCH-09", ["Assigned issuer decisions"], "Verify withdrawal with an independently assigned issuer."],
  ["CSR-06", ["Expiring portfolio links"], "Verify signed-out links and retention rules."],
  ["CSR-06",["Six-section Record download"],"Verify authenticated downloads and the retention policy."],
  ["ARCH-03",["Editable role and network recommendations"],"Check proposal decisions without record changes across devices."],
  ["PHASE-01",["Private session guard"],"Confirm recovery and session transitions across private pages."],
  ["ARCH-03",["Achievement summary suggestions"],"Check fact preservation across suggestion entry points."],
  ["ARCH-09",["Current issuer evidence"],"Confirm withdrawals and expired decisions in all trust consumers."],
  ["CSR-04",["Record sources and portfolio projections"],"Verify saved source coverage through each engine."],
  ["ARCH-05",["Achievement revisions and removal"],"Check profile writes and revisions across active sessions."],
  ["PHASE-01",["Account recovery and expired links"],"Confirm recovery and private-route denial on both device sizes."],
  ["CSR-05",["Reviewed achievement saves"],"Verify the transaction and access rules together with the remaining profile workflows."],
  ["CSR-04",["Learning download and trust limits"],"Verify field access at each consumer and full export coverage."],
  ["ARCH-09",["Evidence issuer authority"],"Independently authorize issuer assignments and connect current decisions to every trust consumer."],
  ["ONBOARDING-COMMUNITY-PARTNER",["Community Partner document resubmission"],"Independent review and student access controls remain separate."],
  ["CSR-06",["Saved achievement search and download"],"The download is limited to personal achievement fields. Full portability remains open."],
  ["CSR-06",["Record history privacy and authenticated verification (Codex)"],"Validate lifecycle behavior for deleted profiles. Full portability and time-based retention remain open."],
  ["ARCH-05",["Scholar Record corrections and claim history (Codex)"],"Partial work for plan rows 1–9. Verify signed-in corrections, issuer authority and data retention before release."],
  ["ARCH-08",["Recommendation acceptance and undo","Role recommendation choices","Network recommendation choices"],"Save decisions across sessions and verify editing, deferral and consent before sharing."],
  ["FIN-06",["Scenario Lab estimate explanation"],"Show assumptions and demonstrate reviewed educational content without using private financial data."],
  ["SCH-06",["Scholarship safety checklist"],"Add protected reporting and track the application outcome."],
  ["MEN-03",["Mentor fit checklist"],"Explain actual matches using expertise, availability, capacity and safety constraints."],
  ["CAR-04",["Career comparison and goal history"],"Save a goal with consent and restore versions after signing in again."],
  ["CAR-05",["Career aspiration and evidence labels"],"Link authorized credentials and handle revoked evidence."],
  ["RES-04",["Résumé editor and text download"],"Save edits, order and selections across sessions and explain tailoring."],
  ["RES-06",["Résumé number reminder"],"Trace generated claims to evidence and prevent unsupported metrics. The reminder only detects digits."],
  ["PHASE-07",["Badge search","Certificate search","Affordable in-stock rewards"],"Learning, credentials and rewards. Verify earning, ownership and redemption end to end."],
  ["PHASE-11",["Community event search","Mentorship open seats","Events with spare capacity"],"Events and mentorship. Verify registration, cancellation and capacity changes."],
  ["PHASE-10",["Recruiting target search"],"Recruiting. Verify permitted target management and follow-up."],
  ["PHASE-05",["Photo album search"],"Network and feed is the closest suggested area. Confirm album visibility and sharing permissions."]
];
export function linkFeatures(features,missions){
  const ids=new Set(missions.map(m=>m.id));
  return features.map(f=>{
    const match=links.find(([,names])=>names.includes(f.name));
    if(!match)return f;
    const [code,,remaining]=match;
    const phase=code.startsWith("PHASE-");
    const missionId="048-"+(phase||code.startsWith("ONBOARDING-")?"":"requirement-")+code.toLowerCase();
    if(!ids.has(missionId))return f;
    return {...f,missionId,contribution:code+(phase?" · Suggested area":" · Partial requirement"),remaining};
  });
}
