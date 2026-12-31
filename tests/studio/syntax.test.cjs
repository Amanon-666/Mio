'use strict';
// Other cases run excerpts of the page scripts. One bad declaration still
// stops a whole file, and everything after it, from loading.
const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const studio=path.join(__dirname,'../../studio');
test('每个页面脚本和服务模块都能完整解析',()=>{
  for(const name of fs.readdirSync(studio)){
    if(!/\.c?js$/.test(name))continue;
    const source=fs.readFileSync(path.join(studio,name),'utf8').replace(/^#!.*/,'');
    assert.doesNotThrow(()=>name.endsWith('.cjs')?vm.compileFunction(source):new vm.Script(source),name);
  }
});
