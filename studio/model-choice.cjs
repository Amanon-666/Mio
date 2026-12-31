'use strict';
// People and agents name a model the way they say it: "helium", "Gemini
// Helium", "sol". Turn that into one catalog ID, or explain what to choose.
// The same rule serves every provider. This module reads no catalog itself.
const {providerError}=require('../../shared/turn-outcome.cjs');
const refuse=message=>{throw providerError('model',message)};
const effortSuffix=/-(none|low|medium|high|xhigh|max)$/;
const plain=s=>(s||'').toLowerCase().replace(/[^\p{L}\p{N}]+/gu,'-').replace(/^-|-$/g,'');

function versionIn(parts,numbers){
  if(!numbers.length)return true;
  for(let i=0;i+numbers.length<=parts.length;i++)
    if(numbers.every((n,k)=>parts[i+k]===n))return true;
  return false;
}

// Rows are {id,name,resolvedModel}. Several matches mean the name is ambiguous. A broader
// rule applies only when no stricter one matched, and never picks between two.
function matches(rows,requested){
  const exact=rows.filter(row=>row.id===requested);
  if(exact.length)return exact;
  const alias=plain(requested);
  if(!alias)return [];
  const words=alias.split('-');
  const rules=[
    row=>plain(row.id)===alias,
    row=>plain(row.name)===alias||plain(row.id).split('-').at(-1)===alias,
    row=>{
      const parts=plain(row.id+' '+(row.resolvedModel||'')).split('-');
      // Version numbers are matched as a run, in order: "opus 5.5" names
      // claude-opus-5-5, never claude-opus-4-5 just because it contains a 5.
      return words.every(word=>parts.includes(word))&&versionIn(parts,words.filter(word=>/^\d+$/.test(word)));
    }
  ];
  for(const rule of rules){
    const found=rows.filter(rule);
    if(found.length)return found;
  }
  return [];
}

function resolve(rows,requested,agent){
  if(!rows.length)refuse(agent+' 没有返回可用模型，请检查所选登录和 CLI 版本。');
  const found=matches(rows,requested);
  if(found.length===1)return found[0];
  const ids=(found.length?found:rows).map(row=>row.id).join('、');
  refuse(found.length?'「'+requested+'」对应多个 '+agent+' 模型，请使用完整模型 ID，可选 '+ids+'。':
    agent+' 没有名为「'+requested+'」的模型，可选 '+ids+'。');
}

// An undefined list means the provider did not declare its levels.
function checkEffort(id,levels,effort){
  if(!effort||!levels||levels.includes(effort))return;
  refuse(levels.length?id+' 不支持该思考强度，请选择 '+levels.join('、')+'。':id+' 不支持指定思考强度，请移除该设置。');
}

module.exports={plain,matches,resolve,checkEffort,effortSuffix,refuse};
