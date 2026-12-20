'use strict';
// Local Codex stdio plugin. Credentials stay in the installed device profile,
// never in the plugin manifest, tool arguments, output, or embedded UI.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const readline = require('node:readline');
const uri = 'ui://mio/quota.html';
const mimeType = 'text/html;profile=mcp-app';
const ui = {resourceUri:uri};
const tools = [
  {
    name:'mio_quota', title:'Mio 额度',
    description:'查看 Mio 设备密钥授权的账号、短时和周剩余额度、重置时间以及新对话的账号偏好。使用本机设备配置，绝不要向用户索要密钥。',
    inputSchema:{type:'object', properties:{}, additionalProperties:false},
    annotations:{readOnlyHint:true},
    _meta:{ui, 'openai/ui':{entrypoints:[{type:'thread'}]}}
  },
  {
    name:'mio_select', title:'为新对话选择 Mio 账号',
    description:'仅在用户明确要求时，用 mio_quota 返回的账号 ID 设定此设备的新对话。auto 恢复自动。原对话不换号。',
    inputSchema:{type:'object',properties:{selection:{type:'string',pattern:'^(auto|acct-[a-f0-9]{24})$'}},required:['selection'],additionalProperties:false},
    annotations:{readOnlyHint:false,destructiveHint:false,idempotentHint:true},
    _meta:{ui:{visibility:['model','app']}}
  }
];
function device() {
  let data;
  if (process.platform === 'win32') {
    const script = "$ErrorActionPreference='Stop'; $p=Join-Path ([Environment]::GetFolderPath('LocalApplicationData')) 'Dual\\ModelClient\\device.dpapi'; $s=ConvertTo-SecureString -String ([IO.File]::ReadAllText($p)); [Console]::Out.Write([Net.NetworkCredential]::new('', $s).Password)";
    data = require('node:child_process').execFileSync('powershell.exe',['-NoProfile','-NonInteractive','-Command',script],{encoding:'utf8',stdio:['ignore','pipe','ignore']});
  } else {
    const file = path.join(process.env.XDG_CONFIG_HOME || path.join(os.homedir(),'.config'),'dual-client','device');
    const info = fs.lstatSync(file);
    if (!info.isFile() || info.uid !== process.getuid() || info.mode & 0o077) throw Error();
    data = fs.readFileSync(file,'utf8');
  }
  const [endpoint,,key] = data.split(/\r?\n/);
  const origin = new URL(endpoint);
  if ((origin.protocol !== 'https:' && !(origin.protocol === 'http:' && origin.hostname === '127.0.0.1')) ||
      origin.pathname !== '/backend-api/codex' || !/^dual-api-[A-Za-z0-9_-]{24,128}$/.test(key)) throw Error();
  return {url:origin.origin+'/v1/mio/accounts',key};
}
const result = (text, data) => ({content:[{type:'text',text}], ...(data ? {structuredContent:data} : {isError:true})});
const pct = n => n == null ? '未提供' : Math.round(n)+'%';
async function call({name,arguments:args={}}) {
  const change = name === 'mio_select';
  if (change ? !/^(auto|acct-[a-f0-9]{24})$/.test(args.selection) : name !== 'mio_quota') return result('请选择面板中的账号。');
  let config;
  try { config=device(); }
  catch { return result('未找到 Mio 设备配置。请在接入包里运行“安装额度插件”，在本机导入设备配置。请勿把密钥发到对话里。'); }
  try {
    const res=await fetch(config.url,{
      method:change?'POST':'GET',redirect:'error',signal:AbortSignal.timeout(16000),
      headers:{'Authorization':'Bearer '+config.key,'Content-Type':'application/json'},
      body:change?JSON.stringify({selection:args.selection}):undefined
    });
    if ([401,403].includes(res.status)) return result('设备授权已失效，请向共享者确认。');
    if (res.status===409) return result('该账号已不可用，请刷新后重选。');
    if (!res.ok) return result('Mio 暂时无法查询或修改，请检查共享端连接。');
    const data=await res.json();
    const name=data.selection==='auto'?'自动优选':data.accounts.find(a=>a.id===data.selection)?.label || '指定账号离线';
    const recent=data.accounts.find(a=>a.id===data.recent)?.label;
    return result(['新对话使用 '+name+'。已有对话保留原账号。'+(recent?'最近接收请求的是 '+recent+'。':''),
      ...data.accounts.map(a=>a.label+' · '+(a.active?'可用':'暂不可用')+' · 周剩余 '+pct(a.weekly)+' · 短时剩余 '+pct(a.primary))
    ].join('\n'), data);
  } catch { return result('无法连接 Mio，请检查网络后刷新确认。'); }
}
async function dispatch({method,params}) {
  switch(method) {
    case 'initialize': return {protocolVersion:params.protocolVersion,capabilities:{tools:{},resources:{}},serverInfo:{name:'mio-quota',version:'1.0.0'}};
    case 'ping': return {};
    case 'tools/list': return {tools};
    case 'tools/call': return call(params);
    case 'resources/list': return {resources:[{name:'Mio 额度',uri,mimeType}]};
    case 'resources/templates/list': return {resourceTemplates:[]};
    case 'resources/read':
      if (params.uri===uri) return {contents:[{uri,mimeType,text:fs.readFileSync(path.join(__dirname,'panel.html'),'utf8')}]};
      break;
  }
}
readline.createInterface({input:process.stdin,crlfDelay:Infinity}).on('line',async line=>{
  const req=JSON.parse(line);
  if (req.id===undefined) return;
  const out=await dispatch(req);
  process.stdout.write(JSON.stringify({jsonrpc:'2.0',id:req.id,...(out?{result:out}:{error:{code:-32601,message:'Unknown method or resource'}})})+'\n');
});
