'use strict';
// Run in the installer's temporary npm directory. Two entries share one
// highlighter: the file diff, and the code blocks in a reply. Each language
// is its own chunk, fetched the first time something is written in it.
const fs=require('node:fs');
const path=require('node:path');
const {build}=require('esbuild');

const languages=['bibtex','c','cmake','cpp','csharp','css','dart','diff','docker','fish','go','graphql','groovy','html',
  'ini','java','javascript','json','jsonc','jsx','julia','kotlin','latex','less','lua','make','markdown','matlab','mermaid','nginx',
  'objective-c','perl','php','powershell','proto','python','r','ruby','rust','scala','scss','shellscript','shellsession',
  'sql','svelte','swift','toml','tsx','typescript','vue','xml','yaml','zig'];
// Names people write after a fence that no grammar declares itself.
const spoken={golang:'go',node:'javascript',conf:'ini',env:'ini',patch:'diff',plist:'xml',svg:'xml',htm:'html',
  python3:'python',jsonl:'json',json5:'jsonc',terminal:'shellsession',m:'objective-c',h:'c',hpp:'cpp',cc:'cpp',cxx:'cpp',hh:'cpp',
  pyi:'python',ipynb:'json',lock:'yaml',mk:'make',dockerfile:'docker',makefile:'make',cls:'latex',sty:'latex',bib:'bibtex'};

async function bundle(dir){
  const aliases={...spoken};
  for(const name of languages){
    const grammar=(await import('@shikijs/langs/'+name)).default.at(-1);
    for(const alias of grammar.aliases||[])if(!languages.includes(alias))aliases[alias]??=name;
  }
  const loaders='const loaders={'+languages.map(name=>`${JSON.stringify(name)}:()=>import('@shikijs/langs/${name}')`).join(',')+'};';
  const diff=`
      import {registerCustomTheme, registerCustomLanguage, i18n} from '@pierre/diffs';
      import {theme, names} from './theme.mjs';
      ${loaders}
      for(const name in loaders)registerCustomLanguage(name,loaders[name]);
      registerCustomTheme(theme.name,async()=>theme);
      i18n.set({locale:'zh-CN',messages:{
        unmodifiedLines:'{count} 行未改动',unknownUnmodifiedLines:'还有未显示的内容',
        loadingUnchangedLines:'正在载入…',failedToLoadUnchangedLines:'无法载入未改动的内容',
        noNewlineAtEndOfFile:'文件末尾没有换行',expandLine:'展开整行',expandAll:'全部展开'
      }});
      const {forFile}=names(loaders,${JSON.stringify(aliases)});
      export const languageOf=path=>forFile(path)||'text';
      export {FileDiff, processFile} from '@pierre/diffs';
    `;
  const code=`
      import {createHighlighterCore} from 'shiki/core';
      import {createJavaScriptRegexEngine} from 'shiki/engine/javascript';
      ${loaders}
      const aliases=${JSON.stringify(aliases)};
      ${fs.readFileSync(path.join(__dirname,'highlight.mjs'),'utf8')}
    `;
  const result=await build({
    entryPoints:{index:'mio:diff',highlight:'mio:code'},
    outdir:dir,splitting:true,chunkNames:'[name]-[hash]',format:'esm',platform:'browser',target:'safari17',
    bundle:true,minify:true,metafile:true,legalComments:'inline',
    // Pierre's optional @pierre/patches backend embeds a WebAssembly module.
    // Its three exports match jsdiff, the library's default JS backend.
    alias:{'@pierre/patches':'diff'},
    plugins:[{name:'mio-diff-backend',setup(api){
      api.onResolve({filter:/^mio:/},input=>({path:input.path,namespace:'entry'}));
      api.onLoad({filter:/.*/,namespace:'entry'},input=>({contents:input.path==='mio:diff'?diff:code,resolveDir:__dirname}));
      // Exclude optional dynamic imports at build time, not via CDN fallbacks.
      api.onResolve({filter:/^(?:\.\/backends\/highlights\.js|@pierre\/(?:highlights\/themes\/loader|theming\/themes)|shiki\/(?:wasm|engine\/oniguruma|langs))$/},
        input=>input.kind==='dynamic-import'?{path:input.path,namespace:'unused'}:null);
      api.onLoad({filter:/.*/,namespace:'unused'},()=>({contents:"throw new Error('Optional highlighter not bundled')"}));
    }}],
  });
  const modules=new Set();
  for(const output of Object.values(result.metafile.outputs))for(const [file,info] of Object.entries(output.inputs)){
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
bundle(process.argv[2]).catch(error=>{console.error(error);process.exitCode=1});
