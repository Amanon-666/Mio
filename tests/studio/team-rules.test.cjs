'use strict';
const assert=require('node:assert/strict');
const {test}=require('node:test');
const path=require('node:path');
const {redact,task}=require(path.join(__dirname,'../../studio/team-rules.cjs'));

test('脱敏只隐藏赋给密钥名的值，不改坏普通代码',()=>{
  for(const code of ['maxTokens=128000','const tokenCount = computeTokens(input);','if(token===undefined)return',
    'token: getToken()','共 842 tokens: 正常'])assert.equal(redact(code),code);
  assert.equal(redact('password=hunter2hunter'),'password=[已隐藏]');
  assert.equal(redact('export GITHUB_TOKEN=ghp_abcdefghijklmnop'),'export GITHUB_TOKEN=[已隐藏]');
  assert.equal(redact('api_key: "sk_live_abcdef"'),'api_key: [已隐藏]');
});

test('任务正文保留换行，代码和 diff 不被压成一行',()=>{
  const diff='--- a/x.py\r\n+++ b/x.py\n@@\n-def f():\n+def f(x):\n     return 1\n\n\n\n结束';
  assert.equal(task(diff),'--- a/x.py\n+++ b/x.py\n@@\n-def f():\n+def f(x):\n     return 1\n\n结束');
  assert.throws(()=>task('  \n '),/1 到 1800/);
});
