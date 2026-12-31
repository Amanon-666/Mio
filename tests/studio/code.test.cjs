const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const studio=path.join(__dirname,'../../studio'),read=name=>fs.readFileSync(path.join(studio,name),'utf8');

test('语法分类与明暗两套颜色一一对应，正文和对比共用同一份',async()=>{
  const {kinds,theme,kindOf}=await import(path.join(studio,'runtime/theme.mjs'));
  const css=read('code.css'),light=css.match(/:root \{([^}]+)\}/)[1],dark=css.match(/dark-tech\] \{([^}]+)\}/)[1];
  for(const kind of Object.keys(kinds)){
    assert.equal(kindOf('var(--code-'+kind+')'),kind);
    assert.match(light,new RegExp('--code-'+kind+':'),kind);
    // 普通文字跟随界面正文色，其余每种都要有暗色。
    if(kind==='text')continue;
    assert.match(dark,new RegExp('--code-'+kind+':'),kind+' 暗色');
    assert.match(css,new RegExp('\\[data-code='+kind+'\\]'),kind);
  }
  assert.equal(kindOf('#123456'),'text');
  // 对比视图只认主题名，两边写的必须是同一个。
  assert.match(read('changes.js'),new RegExp("theme:\\{light:'"+theme.name+"',dark:'"+theme.name+"'\\}"));
  // 安装时要把打包需要的文件都带上。
  for(const name of read('runtime/highlight.mjs').matchAll(/from '\.\/([^']+)'/g))assert.ok(read('install.py').includes("'"+name[1]+"'"),name[1]);
});

test('没有标题时不把会话 ID 当名字',()=>{
  const context={document:{documentElement:{lang:'zh-CN'}},localStorage:{getItem:()=>null,setItem(){}}};context.window=context;
  vm.runInNewContext(read('groups.js'),context);
  const {title}=context.MioGroups,id='01a2b6f7-1315-7cc3-877d-467afe7308f6';
  for(const value of ['',null,id,'  ','a'.repeat(32)])assert.equal(title(value),'新对话');
  assert.equal(title('会话 9','会话 9'),'新对话');
  assert.equal(title(' 修\n导出 '),'修 导出');
});

test('组里的自动编号不和已有称呼重名，主对话保留自己的标题',()=>{
  const context={document:{documentElement:{dataset:{}}},getComputedStyle:()=>({getPropertyValue:()=>''}),localStorage:{getItem:()=>null},
    MioBoard:{exchanges:{ended:()=>false}}};context.window=context;
  vm.runInNewContext(read('people.js'),context);
  const short=(provider,n)=>(provider==='claude'?'Claude':'Codex')+' '+n;
  const slots=(items,round)=>{
    const seats=context.MioPeople.memberships(new Map(items.map(x=>[x.id,x])),new Map([['r',{id:'r',createdBy:{},...round}]]),short);
    return [...seats].map(([id,seat])=>[id,seat.slot,seat.leader]);
  };
  const labels={'claude:a':'claude-1','claude:b':'claude-2','codex:c':'codex-1'},ids=Object.keys(labels);
  assert.deepEqual(slots([{id:'claude:a',kind:'chat',title:'导出重复扣费'},{id:'claude:b',kind:'chat',title:'新对话',alias:'Claude 1'},
    {id:'codex:c',kind:'terminal',title:'Codex'}],{ids,labels}),
    [['claude:a',undefined,true],['claude:b','Claude 1',false],['codex:c','Codex 1',false]]);
  assert.deepEqual(slots([{id:'claude:a',kind:'chat',title:'Codex 1'},{id:'claude:b',kind:'chat',title:'审稿'},{id:'codex:c',kind:'chat',title:'查错'}],{ids,labels}),
    [['claude:a',undefined,true],['claude:b','Claude 1',false],['codex:c','Codex 2',false]]);
  // 几个终端互相协作时，标题往往一样，仍然靠编号区分；编号绕开别人起好的名字。
  assert.deepEqual(slots([{id:'claude:a',kind:'terminal',title:'Mio'},{id:'claude:b',kind:'terminal',title:'Mio',alias:'Claude 1'},
    {id:'codex:c',kind:'terminal',title:'Mio'}],{ids,labels}),
    [['claude:a','Claude 2',true],['claude:b','Claude 1',false],['codex:c','Codex 1',false]]);
});

test('后台给代码上色：分批到的文字和一次读完结果相同，不认识的语言只问一次',async()=>{
  const posted=[];let compiled=0;
  // 假语法：引号会跨行，用来核对每一批都接着上一批的位置读。
  const tokens=(code,lang,state=false)=>{
    const lines=code.split('\n').map(line=>[...line].map(c=>{const was=state;if(c==='"')state=!state;return [c,was||state?'string':'text']}));
    return {lines,state};
  };
  const context={grammar:{resolve:name=>name==='ts'&&'ts',forFile:path=>path.endsWith('.ts')&&'ts',load:async()=>{compiled++},tokens},postMessage:m=>posted.push(m)};
  vm.runInNewContext(read('code-worker.js').replace(/import\('[^']+'\)/,'grammar'),context);
  const ask=async data=>{const id=posted.length;context.onmessage({data:{id,...data}});while(posted.length===id)await new Promise(setImmediate);assert.equal(posted[id].id,id);return posted[id].result&&JSON.parse(JSON.stringify(posted[id].result))};
  const text='a "b\nc" d\n\ne "f';
  const whole=await ask({job:1,name:'ts',add:text,first:true,only:true});
  assert.equal(whole.length,text.length);
  const lines=[];let last;
  for(let i=0;i<text.length;i+=3){
    const part=await ask({job:2,name:'ts',add:text.slice(i,i+3),first:!i});
    lines.push(...part.lines);last=part.last;
    assert.equal(part.length,Math.min(text.length,i+3));
    // 画出来的字始终等于已经读到的原文。
    assert.equal([...lines,last].map(line=>line.map(([c])=>c).join('')).join('\n'),text.slice(0,i+3));
  }
  assert.deepEqual([...lines,last],[...whole.lines,whole.last]);
  assert.equal(await ask({job:3,name:'诗',add:'x',first:true}),null);
  // 早就收走的一份不能从半截接着读。
  assert.equal(await ask({job:1,name:'ts',add:'x',first:false}),undefined);
  assert.ok(compiled);
});
