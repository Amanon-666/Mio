// What a command, a path or an output may show. The relay applies it before a
// step is stored, the page applies it before native activity is drawn. Always
// work on a copy: the original event still belongs to the session.
const MioRedact=(()=>{
  const hidden='••••';
  const secrets=text=>String(text??'')
    .replace(/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)/g,hidden)
    .replace(/\b(?:dual-(?:api|local|studio)-|sk-|gh[pousr]_|github_pat_|glpat-|xox[abprs]-|AIza|AKIA)[\w-]{8,}|\beyJ[\w-]+\.[\w-]+\.[\w-]+/g,hidden)
    .replace(/\b(Bearer|Basic)\s+[\w+/=.-]+/ig,'$1 '+hidden)
    .replace(/(\b(?:set-cookie|cookie)\s*:\s*)[^\r\n"']+/ig,'$1'+hidden)
    .replace(/((?:^|[^\w-])[\w-]{0,80}(?:api[-_]?key|access[-_]?key|private[-_]?key|token|secret|password|passwd|authorization|cookie|credential)(?:[-_][\w-]{0,40})?["']?\s*[:=]\s*|--[\w-]{0,40}(?:key|token|secret|password|passwd)\s+)(?:"[^"\n]*"|'[^'\n]*'|[^\s,;&"'{}]+)/ig,'$1'+hidden)
    .replace(/\b([a-z][a-z\d+.-]{1,20}:\/\/)[^/\s@]+:[^/\s@]+@/gi,'$1'+hidden+'@');
  const home=text=>text.replace(/(^|[\s"'=:(])\/(?:Users|home)\/[^/\s"']+(?=\/|$|[\s"'])/g,'$1~');
  const lines=text=>text.replace(/\x1b\[[\d;?]*[ -/]*[@-~]|\x1b\][^\x07]*(?:\x07|\x1b\\)/g,'').replace(/\r\n?/g,'\n')
    .replace(/[^\P{Cc}\n\t]/gu,'');
  function limit(text,max){
    if(text.length<=max)return text;
    return text.slice(0,max-1).replace(/[\uD800-\uDBFF]$/,'').trimEnd()+'…';
  }
  // Inside the project a path starts at the project. Elsewhere it starts at ~.
  function place(file,cwd){
    if(typeof file!=='string'||/[\p{Cc}\p{Cf}]/u.test(file))return '';
    let path=file.trim();
    if(cwd&&path.startsWith(cwd+'/'))path=path.slice(cwd.length+1)||'.';
    else if(path===cwd)path='.';
    return limit(secrets(home(path)),240);
  }
  // A script passed inline is content. Say how long it is, keep its opening.
  function command(source,cwd){
    if(typeof source!=='string')return '';
    let text=lines(source).trim();
    if(cwd)text=text.replace(/^cd\s+(["']?)([^"'\n;&]+)\1\s*(?:&&|;)\s*/,(all,q,dir)=>dir.trim()===cwd?'':all)
      .split(cwd+'/').join('');
    const rows=text.split('\n');
    if(rows.length>6)text=rows.slice(0,4).join('\n')+'\n…（共 '+rows.length+' 行）';
    return limit(home(secrets(text)),600);
  }
  // Search words and web addresses. A query string can carry a session.
  function phrase(source){
    if(typeof source!=='string')return '';
    const text=lines(source).replace(/\s+/g,' ').trim();
    const url=/^(https?:\/\/[^\s?#]+)[?#]/i.exec(text);
    return limit(home(secrets(url?url[1]:text)),240);
  }
  const vault=/(?:^|[\s/"'=<])(?:\.env(?!\.(?:example|sample|template))[\w.-]*|\.netrc|\.npmrc|\.pgpass|id_(?:rsa|dsa|ecdsa|ed25519)|[\w.-]*credentials?[\w.-]*|auth\.json|[\w.-]+\.(?:pem|p12|pfx|key|token))(?=$|[\s"';|&>)])|(?:^|[|;&]\s*)(?:printenv\b|security\s+find-|(?:env|set|export)(?=\s*(?:$|[|;&>])))|\/\.(?:ssh|aws|gnupg)\//im;
  const sensitive=source=>typeof source==='string'&&vault.test(source);
  // The end of an output says how it went. Never keep a whole file.
  function output(source,{head=false,max=800,rows=10}={}){
    if(typeof source!=='string')return;
    const all=home(secrets(lines(source))).split('\n').map(row=>limit(row.trimEnd(),240));
    while(all.length&&!all[0])all.shift();
    while(all.length&&!all.at(-1))all.pop();
    if(!all.length)return;
    let kept=head?all.slice(0,rows):all.slice(-rows);
    while(kept.length>1&&kept.join('\n').length>max)kept=head?kept.slice(0,-1):kept.slice(1);
    return {text:kept.join('\n'),cut:all.length-kept.length};
  }
  return {secrets,place,command,phrase,sensitive,output};
})();
if(typeof module==='object')module.exports=MioRedact;
else window.MioRedact=MioRedact;
