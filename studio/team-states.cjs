'use strict';
// The one place that says how a team request may move. A request is queued,
// may wait for attention, is sent, lands in the member's terminal or inbox
// (submitted), is taken up (working), and ends once: done, failed or stopped.
// Only a failure that never left Mio may be queued again.
const active=new Set(['queued','attention','sending','submitted','working']);
const ended=new Set(['done','failed','stopped']);
const next={
  '':['queued'],
  queued:['queued','attention','sending'],
  attention:['queued','attention','sending'],
  sending:['submitted','working'],
  submitted:['submitted','working'],
  working:['working'],
  failed:['queued'],
};
const labels={queued:'已排队',attention:'需要处理',sending:'发送中',submitted:'已送达',working:'处理中',
  done:'完成',failed:'失败',stopped:'已停止'};

function allowed(from='',to){
  if(ended.has(to))return active.has(from);
  return !!next[from]?.includes(to);
}
const warned=new Set();
// In tests an illegal move fails loudly. In use it is reported once per
// kind and the request goes on, so a slip never strands someone's work.
function check(row,to){
  const from=row.state||'';
  if(allowed(from,to))return true;
  const kind=from+'>'+to;
  if(process.env.MIO_STRICT_STATES==='1')throw Error('非法的任务状态变化：'+kind+'（第 '+row.no+' 项）');
  if(!warned.has(kind)){warned.add(kind);console.warn('mio team: unexpected state change',kind)}
  return false;
}
module.exports={active,ended,allowed,check,labels};
