const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const file=path.join(__dirname,'../../ui/arts/backdrop.js');

// 用存好的测量结果启动真实模块，取它交给界面的明暗两套颜色。
async function colours(record){
  const meta={id:'0a1b2c3d',width:1600,height:900,across:.5,down:[.1,.9],strength:.5,thumb:'x',pick:0,
    low:[.12,.12,.12],high:[.97,.96,.93],...record};
  let given;
  const root={dataset:{palette:'photo',theme:'minimal-light'},style:{setProperty(){},removeProperty(){}}};
  const context={console,setTimeout,clearTimeout,innerWidth:1440,innerHeight:860,indexedDB:{},navigator:{},addEventListener(){},
    document:{documentElement:root,head:{append(){}},createElement:()=>({dataset:{},append(){}}),addEventListener(){}},
    localStorage:{getItem:()=>JSON.stringify(meta),setItem(){},removeItem(){}},
    MioAppearance:{photo:()=>({id:meta.id,light:'',dark:''}),veil(){},setPhoto:(id,light,dark)=>{given={light,dark}}}};
  context.window=context;
  vm.runInNewContext(fs.readFileSync(file,'utf8'),context);
  await new Promise(resolve=>setTimeout(resolve,10));
  const names=['bg','panel','rail','text','muted','accent'];
  return Object.fromEntries(Object.entries(given).map(([mode,inks])=>[mode,Object.fromEntries(names.map((n,i)=>
    [n,inks.slice(i*6,i*6+6).match(/../g).map(x=>parseInt(x,16))]))]));
}
const straw={base:[95,.05],hues:[[92,.14],[190,.06]]};

test('黄色调的图片不把界面染成土色：外框偏冷，主题色用 Mio 的紫',async()=>{
  const {light,dark}=await colours(straw);
  for(const set of [light,dark]){
    for(const name of ['bg','panel','rail'])assert.ok(set[name][2]>=set[name][0],name+' '+set[name]);
    const [r,g,b]=set.accent;assert.ok(b>r&&r>g,'accent '+set.accent);
    assert.ok(b-g>40,'强调色要看得出颜色 '+set.accent);
  }
});

test('自己点选的黄色照样保留，旧记录里选过的颜色也算',async()=>{
  for(const record of [{...straw,chosen:true},{base:[95,.05],hues:[[190,.06],[92,.14]],pick:1}]){
    const [r,g,b]=(await colours(record)).dark.accent;
    assert.ok(r>b&&g>b,'accent '+[r,g,b]);
  }
});

test('本来就干净的图片仍用它自己的颜色',async()=>{
  const {light}=await colours({base:[240,.05],hues:[[245,.12],[92,.1]]});
  const [r,g,b]=light.accent;
  assert.ok(b>g&&g>r,'accent '+light.accent);
});
