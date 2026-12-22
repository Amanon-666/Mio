// Adapted from stablyai/orca beabd15f6219f542ae76a0d26b02062db0cfca07
// src/shared/orchestration/orchestration-task-summary.ts (MIT, LICENSE.orca)
// Keep a display-specific length without splitting a UTF-16 surrogate pair.
function abbreviateOrchestrationText(text,limit=160) {
  const flat = text.replace(/\s+/g,' ').trim();
  if (flat.length <= limit) return flat;
  const sliced = flat.slice(0,limit-1);
  const lastUnit = sliced.charCodeAt(sliced.length-1);
  const body = lastUnit >= 0xd800 && lastUnit <= 0xdbff ? sliced.slice(0,-1) : sliced;
  return body.trimEnd()+'…';
}
if(typeof module==='object')module.exports=abbreviateOrchestrationText;
else window.OrcaBrief=abbreviateOrchestrationText;
