'use strict';
// Run in the installer's temporary npm directory. Only the JS renderer,
// plain-text languages and the two local themes are used in Mio.
const fs=require('node:fs');
const path=require('node:path');
const {build}=require('esbuild');

async function bundle(dir){
  const result=await build({
    stdin:{resolveDir:__dirname,contents:`
      import {registerCustomTheme, i18n} from '@pierre/diffs';
      registerCustomTheme('pierre-light',()=>import('@pierre/theme/pierre-light'));
      registerCustomTheme('pierre-dark',()=>import('@pierre/theme/pierre-dark'));
      i18n.set({locale:'zh-CN',messages:{
        unmodifiedLines:'{count} 行未改动',unknownUnmodifiedLines:'还有未显示的内容',
        loadingUnchangedLines:'正在载入…',failedToLoadUnchangedLines:'无法载入未改动的内容',
        noNewlineAtEndOfFile:'文件末尾没有换行',expandLine:'展开整行',expandAll:'全部展开'
      }});
      export {FileDiff, processFile} from '@pierre/diffs';
    `},
    outfile:path.join(dir,'index.js'),format:'esm',platform:'browser',target:'safari17',
    bundle:true,minify:true,metafile:true,legalComments:'inline',
    // Pierre's optional @pierre/patches backend embeds a WebAssembly module.
    // Its three exports match jsdiff, the library's default JS backend.
    alias:{'@pierre/patches':'diff'},
    plugins:[{name:'mio-diff-backend',setup(api){
      // Exclude optional dynamic imports at build time, not via CDN fallbacks.
      api.onResolve({filter:/^(?:\.\/backends\/highlights\.js|@pierre\/(?:highlights\/themes\/loader|theming\/themes)|shiki\/(?:wasm|engine\/oniguruma|langs))$/},
        input=>input.kind==='dynamic-import'?{path:input.path,namespace:'unused'}:null);
      api.onLoad({filter:/.*/,namespace:'unused'},()=>({contents:"throw new Error('Optional highlighter not bundled')"}));
    }}],
  });
  const modules=new Set();
  for(const [file,info] of Object.entries(Object.values(result.metafile.outputs)[0].inputs)){
    const name=file.match(/^node_modules\/((?:@[^/]+\/)?[^/]+)\//)?.[1];
    if(name&&info.bytesInOutput)modules.add(name);
  }
  const licenses=[];
  for(const name of [...modules].sort()){
    const folder=path.join(__dirname,'node_modules',name);
    const pkg=JSON.parse(fs.readFileSync(path.join(folder,'package.json'),'utf8'));
    const files=fs.readdirSync(folder).filter(f=>/^(?:LICENSE|NOTICE)(?:\..+)?$/i.test(f));
    licenses.push(name+' '+pkg.version+' ('+pkg.license+')');
    if(!files.length)throw Error('Missing license for '+name);
    for(const f of files)licenses.push(fs.readFileSync(path.join(folder,f),'utf8'));
  }
  fs.writeFileSync(path.join(dir,'LICENSES.txt'),licenses.join('\n\n'));
}
bundle(process.argv[2]);
