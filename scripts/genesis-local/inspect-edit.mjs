import ts from "typescript";
import assert from "node:assert/strict";
import {execFileSync} from "node:child_process";
import {readFileSync,writeFileSync} from "node:fs";
import {join,resolve} from "node:path";
import {pathToFileURL} from "node:url";
import {createHash} from "node:crypto";
import {discover} from "./free-edit.mjs";
const hash=value=>createHash("sha256").update(value).digest("hex");
const parse=src=>ts.createSourceFile("change.tsx",src,ts.ScriptTarget.Latest,true,ts.ScriptKind.TSX);
const methods=new Set(["trim","includes","startsWith","endsWith","toLowerCase","toUpperCase","some","every","filter","split","indexOf"]);
const operators=new Set(["===","!==","<",">","<=",">=","&&","||","??","+","-"]);
export function checkJSX(jsx,locals){
  assert(typeof jsx==="string"&&jsx.length<650&&!/[\r\n\u202a-\u202e\u2066-\u2069]|https?:|www\.|@|\/\*/i.test(jsx));
  const tree=parse(jsx);
  assert(!tree.parseDiagnostics.length&&tree.statements.length===1);
  const root=tree.statements[0].expression;
  assert(root&&ts.isJsxElement(root)&&root.getText()===jsx&&root.openingElement.getText()==='<p role="status">');
  let dynamic=false,conditional=false;
  function expr(n,scope){
    if(ts.isIdentifier(n)){assert(scope.has(n.text),"Unknown variable "+n.text);dynamic=true;return}
    if(ts.isNumericLiteral(n)||ts.isStringLiteral(n)||[ts.SyntaxKind.TrueKeyword,ts.SyntaxKind.FalseKeyword,ts.SyntaxKind.NullKeyword].includes(n.kind))return;
    if(ts.isParenthesizedExpression(n))return expr(n.expression,scope);
    if(ts.isPrefixUnaryExpression(n)&&n.operator===ts.SyntaxKind.ExclamationToken)return expr(n.operand,scope);
    if(ts.isConditionalExpression(n)){
      conditional=true;
      for(const x of [n.condition,n.whenTrue,n.whenFalse])expr(x,scope);
      return;
    }
    if(ts.isBinaryExpression(n)&&operators.has(n.operatorToken.getText())){
      expr(n.left,scope);expr(n.right,scope);return;
    }
    if(ts.isElementAccessExpression(n)&&ts.isNumericLiteral(n.argumentExpression))return expr(n.expression,scope);
    if(ts.isPropertyAccessExpression(n)&&!["constructor","prototype","__proto__"].includes(n.name.text))return expr(n.expression,scope);
    if(ts.isCallExpression(n)&&ts.isPropertyAccessExpression(n.expression)&&n.expression.name.text==="test"&&
      n.expression.expression.kind===ts.SyntaxKind.RegularExpressionLiteral&&n.arguments.length===1&&
      /^\/(?:\\d|\[0-9\])\+?\/$/.test(n.expression.expression.getText()))return expr(n.arguments[0],scope);
    if(ts.isCallExpression(n)&&ts.isPropertyAccessExpression(n.expression)&&methods.has(n.expression.name.text)&&!n.typeArguments){
      expr(n.expression.expression,scope);
      for(const arg of n.arguments){
        if(ts.isArrowFunction(arg)){
          assert(arg.parameters.length===1&&ts.isIdentifier(arg.parameters[0].name)&&!arg.parameters[0].initializer&&!arg.modifiers);
          expr(arg.body,new Set([...scope,arg.parameters[0].name.text]));
        }else expr(arg,scope);
      }
      return;
    }
    throw Error("Unsupported expression "+ts.SyntaxKind[n.kind]);
  }
  for(const child of root.children){
    if(ts.isJsxText(child))continue;
    assert(ts.isJsxExpression(child)&&child.expression&&!child.dotDotDotToken);
    assert(ts.isConditionalExpression(child.expression)&&ts.isStringLiteral(child.expression.whenTrue)&&ts.isStringLiteral(child.expression.whenFalse)&&child.expression.whenTrue.text!==child.expression.whenFalse.text,"Expected two different static messages");
    expr(child.expression,new Set(locals));
  }
  assert(dynamic&&conditional,"Feedback must depend on local state");
}
export function apply(source,task,proposal){
  const {anchor,jsx}=proposal;
  assert(typeof anchor==="string"&&anchor.trim().length>8&&!/[\n\r]/.test(anchor));
  const matches=source.split("\n").filter(line=>line.trim()===anchor.trim());
  assert(matches.length===1&&task.source.includes(matches[0]),"Expected one exact anchor in the selected editor");
  const line=matches[0],pos=source.indexOf(line)+line.search(/\S/);
  const tree=parse(source);
  const locals=new Set();
  let parent;
  function walk(node){
    if(ts.isVariableDeclaration(node)&&node.end<pos&&node.getStart()>=source.indexOf(task.source)){
      if(ts.isIdentifier(node.name))locals.add(node.name.text);
      if(ts.isArrayBindingPattern(node.name)&&ts.isBindingElement(node.name.elements[0]))locals.add(node.name.elements[0].name.getText());
    }
    if((ts.isJsxElement(node)||ts.isJsxSelfClosingElement(node)||ts.isJsxExpression(node))&&node.getStart()===pos&&ts.isJsxElement(node.parent))parent=node.parent;
    ts.forEachChild(node,walk);
  }
  walk(tree);assert(parent,"Anchor must be a JSX child");
  checkJSX(jsx,locals);
  const result=source.slice(0,pos)+jsx+"\n"+line.slice(0,line.search(/\S/))+source.slice(pos);
  assert(!parse(result).parseDiagnostics.length);
  return result;
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
  const root=resolve(process.argv[2]),out=resolve(process.argv[3]);
  const json=file=>JSON.parse(readFileSync(join(out,file+".json")));
  const {revision,options}=json("inbox"),selection=json("selection"),feature=json("feature");
  for(const receipt of [selection,feature]){
    assert.equal(receipt.revision,revision);
    assert.equal(receipt.modelSha,"509287f78cb4d4cf6b3843734733b914b2c158e43e22a7f4bf5e963800894d3c");
  }
  const task=options.find(t=>t.key===selection.result.key);
  assert(task&&discover(root,revision,new Set()).some(t=>t.path===task.path&&t.mission===task.mission&&t.source===task.source));
  const src=execFileSync("git",["show",revision+":"+task.path],{cwd:root,encoding:"utf8"});
  assert.equal(readFileSync(join(root,task.path),"utf8"),src);
  const after=apply(src,task,feature.result);
  writeFileSync(join(out,"candidate.tsx"),after,{flag:"wx"});
  console.log(task.code,task.path,hash(after));
}
