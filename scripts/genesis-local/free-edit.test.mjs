import test from "node:test";
import assert from "node:assert/strict";
import {checkJSX,apply} from "./inspect-edit.mjs";
const wrap=expr=>'<p role="status">{'+expr+' ? "Review" : "Edit"}</p>';
const source='function Example(){\n  const [items,setItems]=useState([]);\n  return <div>\n    <strong>Current</strong>\n  </div>;\n}';
const change={anchor:"<strong>Current</strong>",jsx:wrap("items.some(item => item.text.trim().length > 0)")};
test("apply exactly one model-written sibling to an unchanged JSX anchor",()=>{
  const edited=apply(source,{source},change);
  assert.equal(edited.replace(change.jsx+"\n    ",""),source);
  assert.throws(()=>apply(source+source,{source},change));
  assert.throws(()=>apply(source,{source:"unrelated"},change));
  assert.throws(()=>apply(source,{source},{...change,anchor:"const [items,setItems]=useState([]);"}));
});
test("reject effects, globals, nested markup, static output and arbitrary code",()=>{
  for(const value of ["window.location","fetch('x')","items.splice(0)","items[0] = 1","items.constructor","items.some(x=>{return true})","setItems([])","items.some((i = fetch()) => i)","items.some(i=>i.text = 'changed')","items.push('x')","items.some(i=>i())"])
    assert.throws(()=>checkJSX(wrap(value),["items"]),value);
  for(const value of [change.jsx+";run()",'<p role="status">static</p>',change.jsx.replace("<p ","<p onClick={alert} "),change.jsx.replace("</p>","<img /></p>")])
    assert.throws(()=>checkJSX(value,["items"]));
});
test("only simple literal patterns are accepted and user data cannot be echoed",()=>{
  checkJSX(wrap(String.raw`items.some(i => /\d/.test(i.text))`),["items"]);
  for(const code of [wrap("/(a+)+/.test(items)"),wrap("items.length").replace('"Review"',"items[0].text")])
    assert.throws(()=>checkJSX(code,["items"]));
});
