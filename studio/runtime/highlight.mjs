// Classify code, leave the colours to the page.
import {theme, kindOf, names} from './theme.mjs';

let core;
const ready=new Map();
export const {resolve,forFile}=names(loaders,aliases);
export const has=name=>ready.get(name)===true;
export function load(name){
  if(!ready.has(name))ready.set(name,(async()=>{
    core||=createHighlighterCore({themes:[theme],langs:[],engine:createJavaScriptRegexEngine({forgiving:true})});
    core=await core;
    await core.loadLanguage(loaders[name]);
    ready.set(name,true);
  })());
  return ready.get(name);
}
/** Lines of [text, kind]. Pass the returned state to continue below them. */
export function tokens(code,lang,state){
  const result=core.codeToTokens(code,{lang,theme:'mio',grammarState:state,tokenizeMaxLineLength:20000});
  return {state:result.grammarState,lines:result.tokens.map(line=>{
    const parts=[];
    for(const {content,color} of line){
      const kind=kindOf(color),last=parts.at(-1);
      if(last&&(last[1]===kind||!content.trim()))last[0]+=content;
      else parts.push([content,kind]);
    }
    return parts;
  })};
}
