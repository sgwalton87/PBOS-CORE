export async function write(ask,{options},retry){
  if(!options.length)throw Error("No eligible edits");
  const text={type:"string"};
  const select=retry?.selection??await ask("selection","Choose one independently useful client-side change in a local draft editor. Prefer a requirement where live feedback computed from actual user edits can prevent a mistake before export. No server changes or new data. Return the key and a brief reason. Candidates: "+JSON.stringify(options.map(({key,goal,first,path})=>({key,goal,first,path}))),{key:{enum:options.map(o=>o.key)},reason:text},130,42);
  const t=options.find(o=>o.key===select.key);
  const anchors=t.source.split("\n").map(s=>s.trim()).filter(s=>/^<(h[1-4]|p|article|button|label|div)\b/.test(s)&&s.length>=10&&s.length<145&&t.source.split(s).length===2);
  if(retry?.attempt===3&&retry.anchor){
    if(!anchors.includes(retry.anchor))throw Error("Unreviewed location");
    const state=t.source.split("\n").filter(line=>/const |useState|=> \(/.test(line)).slice(0,7);
    return ask("feature",["Write one JSX paragraph as a JSON string. It must start with <p role=\"status\"> and end at </p>. Do not include any button, other JSX, or extra fields inside this string. Use a ternary expression with two short messages. No raw user text in the messages. Use ASCII character classes for regex without backslashes. Return the anchor field unchanged from its enum.",
      ...state, retry.feedback].join("\n"),{anchor:{enum:[retry.anchor]},jsx:text},220,72);
  }
  if(retry?.anchor){
    if(!anchors.includes(retry.anchor))throw Error("Unknown repair location");
    return ask("feature",[
      "You are editing a TSX component in a code editor. Return the complete JSX source of exactly one paragraph with role status. The paragraph body MUST be one React expression in braces with a ternary condition. Return two short double-quoted strings as the true and false results. No static paragraphs or adjacent JSX. No functions except a pure array predicate. No globals, effects, styling or links.",
      "Read-only component state in scope:",t.source.split("\n").filter(line=>/const |useState|=> \(/.test(line)).slice(0,12).join("\n"),
      "Insert before "+retry.anchor,
      retry.feedback,
      "Return code first. It must contain a computed JavaScript condition, ? and : inside braces, and one closing paragraph tag."
    ].join("\n"),{jsx:text,anchor:{enum:[retry.anchor]},title:text,verify:text},300,54+retry.attempt);
  }
  return ask("feature",[
    t.goal,t.first,t.acceptance,
    "Implement a useful part of this requirement. Write actual React JSX for ONE new dynamic feedback paragraph in the existing editor. It must compute a meaningful warning or suggestion from user edits using a condition and two different messages. Address a gap beyond existing feedback. Only use current local values. Ignore excluded or hidden content. No unverifiable claims. Do not repeat the draft itself.",
    "Return anchor copied exactly from ONE unique source line of JSX inside the return where a sibling paragraph can be inserted immediately BEFORE it, and jsx containing the complete new paragraph. Keep JSX under 500 chars, one line. Start with <p role=\"status\">. Only natural language and simple expressions. Use ternary, comparison, property access, safe strings, array methods and simple arrow functions as needed. No imports, assignments, styles, handlers, loops, storage, network or globals. Use ASCII punctuation, no markdown. Describe a concrete before and after check.",
    "Current source excerpt:",t.source,
    retry?.feedback??"Ensure the condition directly addresses the acceptance criterion. Do not just check generic completeness.",
    "The anchor is an existing line selected from the provided enum. Return a new, different paragraph for jsx. No regular expressions unless needed to detect a simple pattern."
  ].join("\n"),{title:text,anchor:{enum:anchors},jsx:text,verify:text},390,54+(retry?.attempt??0));
}
