'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const vm=require('node:vm');
const path=require('node:path');

test('附件进度更新不换图，不能解码时显示文件，离开后释放地址',()=>{
  const created=[],released=[];
  class Element{
    children=[];
    dataset={};
    attributes={};
    append(...nodes){this.children.push(...nodes)}
    replaceChildren(...nodes){this.children=nodes}
    remove(){}
    insertBefore(node,before){
      this.children=this.children.filter(child=>child!==node);
      this.children.splice(before?this.children.indexOf(before):this.children.length,0,node);
    }
    setAttribute(name,value){this.attributes[name]=value}
    removeAttribute(name){delete this.attributes[name]}
  }
  const window={},document={createElement:()=>new Element(),getElementById:()=>null};
  const URL={createObjectURL:file=>{created.push(file);return 'blob:'+created.length},revokeObjectURL:id=>released.push(id)};
  vm.runInNewContext(fs.readFileSync(path.join(__dirname,'../../studio/attachments.js'),'utf8'),{window,document,URL,DualIcon:()=>new Element()});
  const container=new Element(),file={type:'image/heic'},item={key:'one',name:'测试.heic',file};
  const renderer=window.MioAttachments.list(container);
  renderer.render([item]);
  const [row]=container.children,[preview,,progress]=row.children;
  const [image]=preview.children;
  renderer.render([{...item,progress:.28}]);
  assert.equal(container.children[0],row);
  assert.equal(preview.children[0],image);
  assert.equal(progress.textContent,'28%');
  assert.equal(created.length,1);
  image.onerror();
  assert.equal(preview.hidden,true);
  renderer.clear();
  assert.deepEqual(released,['blob:1']);
});
