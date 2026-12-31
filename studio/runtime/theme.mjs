// What each scope of a grammar is called here. The colours themselves live in
// code.css, once, for replies, steps, files and diffs in light and dark.
export const kinds={
  comment:['comment','punctuation.definition.comment','string.quoted.docstring'],
  string:['string','punctuation.definition.string','constant.character.escape','string.regexp','markup.inline.raw'],
  number:['constant.numeric','constant.language','constant.character.numeric','variable.language','support.constant','constant.other.color','keyword.other.unit'],
  keyword:['keyword','storage','keyword.operator.new','keyword.operator.expression','entity.name.tag','punctuation.definition.template-expression','support.type.primitive'],
  call:['entity.name.function','support.function','meta.function-call.generic','variable.function','entity.name.command'],
  type:['entity.name.type','entity.name.class','entity.name.namespace','support.type','support.class','entity.other.inherited-class','markup.heading','entity.name.section'],
  name:['support.type.property-name','meta.object-literal.key','entity.other.attribute-name','variable.other.property','variable.parameter','entity.name.label','keyword.other.definition.ini'],
  added:['markup.inserted'],
  removed:['markup.deleted'],
  text:['keyword.operator','punctuation','meta.embedded','meta.template.expression','storage.type.function.arrow','source.shell string.unquoted'],
};
const ink=name=>`var(--code-${name})`;
export const theme={
  name:'mio',type:'light',
  colors:{'editor.foreground':ink('text'),'editor.background':'var(--ui-canvas)',
    'gitDecoration.addedResourceForeground':ink('added'),'gitDecoration.deletedResourceForeground':ink('removed'),
    'gitDecoration.modifiedResourceForeground':ink('call')},
  settings:[{settings:{foreground:ink('text')}},...Object.keys(kinds).map(name=>({scope:kinds[name],settings:{foreground:ink(name)}}))]
};
/** The kind a painted token stands for. */
export const kindOf=colour=>/^var\(--code-(\w+)\)$/.exec(colour||'')?.[1]||'text';
/** Which grammar a fence or a file name asks for, the same in every view. */
export function names(loaders,aliases){
  const resolve=name=>loaders[name=String(name).toLowerCase()]?name:aliases[name]||'';
  const forFile=path=>{
    const name=path.split('/').at(-1).toLowerCase();
    if(name==='cmakelists.txt')return 'cmake';
    return resolve(name.startsWith('dockerfile')?'docker':name.includes('.')?name.split('.').at(-1):name);
  };
  return {resolve,forFile};
}
