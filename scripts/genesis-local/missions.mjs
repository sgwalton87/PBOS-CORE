// Register each local UI capability once for discovery, inference, reconstruction and review.
import {choices,implementChoice,propose as choiceProposal} from "./choices.mjs";
import {resumeTasks,implementResume,propose as resumeProposal} from "./resume.mjs";
import {careerTasks,implementCareer,propose as careerProposal} from "./career.mjs";
export const missions=new Map([
  ["career",{discover:careerTasks,apply:implementCareer,propose:careerProposal,
    title:()=>"CAR-04 compare career paths and revise a local goal",
    scope:"Partial CAR-04. Compare two student-entered alternatives. Record, undo and redo a local choice. No persistence, verified competency claims or Scholar Record changes."}],
  ["resume",{discover:resumeTasks,apply:implementResume,propose:resumeProposal,
    title:()=>"RES-04 edit and reorder a local résumé draft",
    scope:"Partial RES-04. Blank local draft, section selection, reordering, edits, ordering explanation and plain text download. No Scholar Record writes or verification."}],
  ["choice",{discover:choices,apply:implementChoice,propose:choiceProposal,
    title:id=>"ARCH-08 reversible recommendation choices in "+id.slice(7).replaceAll("-"," "),
    scope:"Local accept, defer, dismiss and undo. No saved decisions, editing or sharing. Network Intelligence uses demonstration data. Partial ARCH-08."}]
]);
export const discoverMissions=root=>Array.from(missions.values()).flatMap(m=>m.discover(root));
