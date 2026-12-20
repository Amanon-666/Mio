'use strict';
// Invoked over the existing paired SSH master. No prompt or shell command
// comes from the browser. Only UUIDs in this host's own index can be resumed.
const providers = require('./providers.cjs');
const {spawn} = require('node:child_process');
async function run() {
  const [action,provider,id] = process.argv.slice(2);
  if (action === 'list') return providers.list();
  if (!['claude','agy'].includes(provider) || !/^[\da-f-]{36}$/i.test(id)) throw Error('无效的会话');
  if (action === 'detail') return providers.detail(provider,id);
  if (action !== 'resume') throw Error('无效的操作');
  const {file,args,cwd} = await providers.command(provider,id);
  const child = spawn(file,args,{cwd,stdio:'inherit'});
  child.on('error', () => {process.exitCode=1; console.error('无法打开原会话');});
  child.on('exit', code => {process.exitCode=code ?? 1;});
}
run().then(value => {if(value) process.stdout.write(JSON.stringify(value));})
  .catch(e => {console.error(e.message);process.exitCode=1;});
