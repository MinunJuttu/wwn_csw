'use strict';

let templateList=null,templateRev=-1,templateID='',stampPreview=null;
async function templateRequest(method,item){
 const response=await fetch(B+'/api/templates',{method,headers:{'X-Map-Write':'1','Content-Type':'application/json'},body:JSON.stringify(item)});
 if(!response.ok)throw Error(response.status===409?'Шаблон уже изменён. Проверьте библиотеку.':'Не удалось сохранить изменения библиотеки.');
 return response.json();
}
function applyTemplates(list,rev){
 templateList=list;
 if(rev!==undefined)templateRev=rev;
 if(stampPreview&&!list.some(t=>t.id===stampPreview.id))cancelTemplate();
 else if(currentDungeon&&dungeonMode==='edit')redrawRemote(tools);
}
function cancelTemplate(){
 stampPreview=null;
 if(tool==='stamp'||tool==='capture')activateTool('select');
}
async function manageTemplate(item,method){
 let name=item.name;
 if(method==='DELETE'){
  if(!confirm('Удалить шаблон «'+name+'»? Размещённые комнаты останутся на карте.'))return;
 }else{
  const v=await ask('Переименовать шаблон',[['name','Название','text',name]]);
  if(!v?.name.trim())return;
  name=v.name;
 }
 try{
  await templateRequest(method,{...item,name});applyTemplates(await mapJSON('templates'));
 }catch(e){status(e.message,'error')}
}
function templateTools(){
 const p=sectionBox('Шаблоны');
 if(tool==='capture'||tool==='stamp'){
  if(tool==='capture')node('p',p,'muted','Выделите прямоугольник на карте от угла до угла.');
  else{
   node('strong',p,'',templateList.find(t=>t.id===stampPreview.id)?.name);
   node('p',p,'muted','Наведите на место вставки и нажмите. Можно разместить несколько копий.');
   const warning=node('div',p,'game-danger');warning.id='stamp-warning';warning.setAttribute('role','alert');
   const buttons=node('div',p,'region-tabs');
   button('Повернуть на 90°',()=>{stampPreview.turn=(stampPreview.turn+1)%4;render()},buttons);
   const flip=button('Отразить',()=>{stampPreview.flip=!stampPreview.flip;render();flip.setAttribute('aria-pressed',String(stampPreview.flip))},buttons);
   flip.setAttribute('aria-pressed',String(stampPreview.flip));
  }
  button('Завершить (Esc)',cancelTemplate,p);return;
 }
 button('Сохранить выделенное как шаблон',()=>{
  const chosen=picked().filter(o=>['icon','text'].includes(o.kind));
  if(chosen.length)saveTemplate({chosen});
  else activateTool('capture');
 },p);
 if(!templateList){node('p',p,'muted','Загрузка библиотеки…');return}
 if(!templateList.length){node('p',p,'muted','Библиотека пока пуста.');return}
 const input=select('Библиотека',templateList.map(t=>[t.id,t.name]),v=>templateID=v,p);
 if(templateList.some(t=>t.id===templateID))input.value=templateID;
 const selectedTemplate=()=>templateList.find(t=>t.id===input.value);
 button('Разместить шаблон',()=>loadTemplate(selectedTemplate()),p).className='primary';
 const actions=node('div',p,'region-tabs');
 button('Переименовать',()=>manageTemplate(selectedTemplate(),'PATCH'),actions);
 button('Удалить шаблон',()=>manageTemplate(selectedTemplate(),'DELETE'),actions);
}
function selectionBounds(rows){
 let left=Infinity,top=Infinity,right=-Infinity,bottom=-Infinity;
 for(const [y,x,end] of rows){
  left=Math.min(left,x);right=Math.max(right,end);top=Math.min(top,y);bottom=Math.max(bottom,y);
 }
 return {left,top,right,bottom};
}
async function saveTemplate({room,chosen,box}){
 const d=currentDungeon,grid=gridSettings();
 const objectCell=o=>gridPoint([o.x,o.y],grid);
 if(chosen)box=selectionBounds(chosen.map(o=>{const {x,y}=objectCell(o);return [y,x,x]}));
 if(room)box=selectionBounds(room.rows);
 const {left,right,top,bottom}=box,width=right-left+1,height=bottom-top+1;
 if(width*height>40000){status('Выделите не более 40 000 клеток.','error');return}
 const result=ask('Сохранить выделенное как шаблон',[['name','Название','text',room?.name]]);
 const options=[['geometry','Геометрия',true],['doors','Двери',true],['furniture','Мебель, ловушки и подписи',true],['monsters','Монстры',true],['descriptions','Описания',true],['state','Текущее игровое состояние',false],['journal','Журнал партии',false]];
 for(const [key,label,checked] of options){
  if(chosen&&['geometry','doors','journal'].includes(key))continue;
  const wrap=node('label',$('fields'),'template-option'),input=node('input',wrap);
  input.type='checkbox';input.name=key;input.checked=checked;node('span',wrap,'',label);
 }
 const v=await result;
 if(!v||d!==currentDungeon){if(tool==='capture')cancelTemplate();return}
 const mask=new Set();
 if(room)for(const [y,a,b] of room.rows)for(let x=a;x<=b;x++)mask.add((y-top)*width+x-left);
 const inside=(x,y)=>x>=left&&x<=right&&y>=top&&y<=bottom&&(!room||mask.has((y-top)*width+x-left));
 const data={width,height,tiles:[],parts:[],rooms:[],objects:[]};
 const parts=new Map(d.geometry.map(part=>[part.id,part]));
 if(v.geometry)for(let y=top;y<=bottom;y++)for(let x=left;x<=right;x++){
  const n=materialAt(parts,x,y);
  if(n&&inside(x,y)){
   const tile=[x-left,y-top,n],style=styleAt(parts,x,y);
   if(style){
    const palette=data.palette??=[];
    const i=palette.findIndex(entry=>sameStyle(entry,style));
    (data.styles??={})[data.tiles.length]=i<0?palette.push(style)-1:i;
   }
   data.tiles.push(tile);
  }
 }
 for(const part of d.geometry){
  const {kind,x,y,axis}=part;
  if(kind==='door'?!v.doors:!v.geometry||!(kind==='stairs'||kind==='wall'&&axis))continue;
  if(!inside(x,y)&&!(axis&&inside(x-(axis==='v'),y-(axis==='h'))))continue;
  const copy={...part,x:x-left,y:y-top};delete copy.id;
  if(kind==='door'&&!v.state)copy.state='closed';
  data.parts.push(copy);
 }
 try{
  if(!chosen&&(v.geometry||v.descriptions||v.journal))for(const r of room?[room]:rooms()){
   const rows=r.rows.filter(([y,a,b])=>y>=top&&y<=bottom&&a<=right&&b>=left)
    .map(([y,a,b])=>[y-top,Math.max(a,left)-left,Math.min(b,right)-left]);
   if(!rows.length)continue;
   const copy={id:r.id,number:r.number,name:r.name,rows};
   if(v.descriptions){copy.summary=r.summary;copy.description=await fullDescription(r.description)}
   if(v.journal)copy.journal=r.journal;
   if(v.state)for(const k of ['exploration','clearing','danger'])copy[k]=r[k];
   data.rooms.push(copy);
  }
  for(const o of chosen||d.objects){
   if(!['icon','text'].includes(o.kind)||!(monster(o)?v.monsters:v.furniture))continue;
   const {x,y}=objectCell(o);
   if(!inside(x,y))continue;
   const copy=clone(o);
   copy.x=(o.x-grid.x)/grid.step-left;copy.y=(o.y-grid.y)/grid.step-top;copy.size/=grid.step;
   if(!v.state){
    for(const key of ['memo','discovered','trapState'])delete copy[key];
    if(copy.stats){copy.stats.hp=copy.stats.maxHP??null;delete copy.stats.status}
   }
   if(!v.descriptions)delete copy.note;
   else if(copy.note)copy.note.description=await fullDescription(copy.note.description);
   data.objects.push(copy);
  }
  if(!data.tiles.length&&!data.parts.length&&!data.rooms.length&&!data.objects.length)throw Error('В выделении нет выбранных элементов.');
  if(currentDungeon!==d)throw Error('Карта изменилась. Выделите участок ещё раз.');
  const saved=await templateRequest('POST',{name:v.name,body:data});
  templateID=saved.id;
  if(d===currentDungeon)cancelTemplate();
  applyTemplates(await mapJSON('templates'));
 }catch(e){status(e.message,'error')}
}
async function loadTemplate(item){
 const d=currentDungeon;
 try{
  const {body}=await mapJSON('templates?id='+encodeURIComponent(item.id));
  if(currentDungeon!==d||dungeonMode!=='edit'||gesture||failed)return;
  const grid=gridSettings(),center=gridPoint([(svg.clientWidth/2-tx)/zoom,(svg.clientHeight/2-ty)/zoom],grid);
  stampPreview={id:item.id,body,turn:0,flip:false,x:center.x,y:center.y};
  activateTool('stamp');
 }catch(e){status(e.message,'error')}
}

// Both preview and placement use the same transform in cell units.
function stampMatrix(){
 const {body,turn,flip,x,y}=stampPreview;
 const w=turn%2?body.height:body.width,h=turn%2?body.width:body.height;
 const left=x-Math.floor(w/2),top=y-Math.floor(h/2);
 const matrix=new DOMMatrix().translate(left+w/2,top+h/2).rotate(turn*90)
  .scale(flip?-1:1,1).translate(-body.width/2,-body.height/2);
 return {matrix,left,top,w,h};
}
function moveStamp(p){
 const warning=$('stamp-warning');
 if(p){
  const {x,y}=gridPoint(p,gridSettings());
  if(x===stampPreview.x&&y===stampPreview.y)return;
  stampPreview.x=x;stampPreview.y=y;
 }
 if(warning)warning.textContent='';
 const g=gridSettings(),{matrix}=stampMatrix();
 $('stamp-preview')?.setAttribute('transform',`translate(${g.x} ${g.y}) scale(${g.step}) matrix(${[matrix.a,matrix.b,matrix.c,matrix.d,matrix.e,matrix.f].join(' ')})`);
}
function drawStamp(){
 if(tool!=='stamp'||!stampPreview||!currentDungeon)return;
 const data=stampPreview.body;
 const group=el('g',{id:'stamp-preview','pointer-events':'none',opacity:.8},layer);
 el('rect',{width:data.width,height:data.height,fill:'#14796824',stroke:'#017560','stroke-width':.09,'stroke-dasharray':'.3 .15'},group);
 const paths=[];
 for(const [x,y,n] of data.tiles)paths[n]=(paths[n]||'')+'M'+x+' '+y+'h1v1h-1Z';
 paths.forEach((d,n)=>el('path',{d,fill:previewColors[n]},group));
 for(const room of data.rooms){
  const d=room.rows.map(([y,a,b])=>'M'+a+' '+y+'h'+(b-a+1)+'v1h-'+(b-a+1)+'Z').join('');
  el('path',{d,fill:'#00807245'},group);
 }
 for(const {kind,axis,x,y} of data.parts){
  const edge=el('g',{transform:`translate(${x} ${y}) rotate(${axis==='v'?90:0})`},group);
  if(kind==='stairs')el('path',{d:'M0 .2H1M0 .5H1M0 .8H1',stroke:'#111','stroke-width':.1},edge);
  else el('rect',{y:-.1,width:1,height:.2,fill:kind==='door'?'#b06116':'#111'},edge);
 }
 for(const o of data.objects){
  if(o.kind==='icon')el('image',{x:o.x-o.size/2,y:o.y-o.size/2,width:o.size,height:o.size,href:url(o.path),transform:`translate(${o.x} ${o.y}) rotate(${o.rotation||0}) scale(${o.mirror?-1:1} 1) translate(${-o.x} ${-o.y})`},group);
  else el('text',{x:o.x,y:o.y,'font-size':o.size},group).textContent=o.text;
 }
 moveStamp();
}
function stampRows(rows,cell){
 const lines=new Map();
 for(const [y,a,b] of rows){
  for(let x=a;x<=b;x++){
   const [i,j]=cell(x,y);
   if(!lines.has(j))lines.set(j,[]);
   lines.get(j).push(i);
  }
 }
 const result=[];
 for(const [j,columns] of [...lines].sort(([a],[b])=>a-b)){
  for(const i of columns.sort((a,b)=>a-b)){
   const last=result.at(-1);
   if(last&&last[0]===j&&last[2]===i-1)last[2]=i;
   else result.push([j,i,i]);
  }
 }
 return result;
}
function placeTemplate(p){
 moveStamp(p);
 const {body,turn,flip}=stampPreview,{matrix,left,top,w,h}=stampMatrix(),grid=gridSettings();
 if(!inBoard({grid},left,top)||!inBoard({grid},left+w-1,top+h-1)){
  $('stamp-warning').textContent='Шаблон выходит за границы карты.';return;
 }
 const layers=new Set(body.objects.map(boardLayer));
 if(body.parts.length||body.tiles.length)layers.add('architecture');
 if(body.rooms.length||body.objects.some(o=>o.note))layers.add('notes');
 for(const k of layers)if(!checkLayer(k))return;
 const pointAt=(x,y)=>matrix.transformPoint({x,y});
 const cell=(x,y)=>{
  const pt=pointAt(x+.5,y+.5);
  return [Math.floor(pt.x),Math.floor(pt.y)];
 };
 const occupied=new Set();
 for(const r of rooms())for(const [y,a,b] of r.rows){
  if(y<top||y>=top+h)continue;
  for(let x=Math.max(left,a);x<=Math.min(left+w-1,b);x++)occupied.add(x+','+y);
 }
 const added=clone(body.rooms);
 const numbers=new Set(rooms().map(r=>r.number)),byNumber=new Map(),byID=new Map();
 let next=1;
 for(const r of added){
  r.rows=stampRows(r.rows,cell);
  for(const [y,a,b] of r.rows)for(let x=a;x<=b;x++)if(occupied.has(x+','+y)){
   $('stamp-warning').textContent='Комнаты пересекаются. Выберите свободное место.';return;
  }
  while(numbers.has(next))next++;
  numbers.add(next);byNumber.set(r.number,next);r.number=next;
  const key=id();byID.set(r.id,key);r.id=key;
 }
 for(const r of added){
  if(!r.description)continue;
  const details=JSON.parse(r.description);
  if(details.links){
   details.links=details.links.replace(/(№\s*|комнат[аыуеой]*\s+)(\d+)/giu,(s,p,n)=>byNumber.has(+n)?p+String(byNumber.get(+n)).padStart(n.length,'0'):s);
   for(const [from,to] of byID)details.links=details.links.replaceAll(from,to);
   r.description=JSON.stringify(details);
  }
 }
 const parts=new Map(currentDungeon.geometry.map(item=>[item.id,item])),g={grid,parts,dirty:new Set()};
 let overlaps=false;
 for(const [index,[a,b,n]] of body.tiles.entries()){
  const style=body.palette?.[body.styles?.[index]];
  const [x,y]=cell(a,b);
  if(materialAt(parts,x,y)||occupied.has(x+','+y))overlaps=true;
  paintCell(g,x,y,n,style);
 }
 for(const key of g.dirty){
  finishBlock(parts.get(key));
 }
 const doorGroups=new Map();
 for(const part of body.parts){
  let x,y,axis,key;
  if(part.kind==='stairs'){[x,y]=cell(part.x,part.y);key=stairID(x,y)}
  else{
   const a=pointAt(part.x,part.y),b=pointAt(part.x+(part.axis==='h'),part.y+(part.axis==='v'));
   x=Math.round(Math.min(a.x,b.x));y=Math.round(Math.min(a.y,b.y));
   axis=Math.abs(a.x-b.x)>.5?'h':'v';key=edgeID(x,y,axis);
  }
  if(parts.has(key))overlaps=true;
  clearEdge(parts,key);
  const copy={...part,x,y,axis,id:key};
  if(part.kind==='door'&&part.doorGroup){
   if(!doorGroups.has(part.doorGroup))doorGroups.set(part.doorGroup,id());
   copy.doorGroup=doorGroups.get(part.doorGroup);
  }
  parts.set(key,copy);
 }
 const items=duplicateObjects(body.objects);
 for(const o of items){
  const pt=pointAt(o.x,o.y);
  o.x=grid.x+pt.x*grid.step;o.y=grid.y+pt.y*grid.step;o.size*=grid.step;
  if(o.kind==='icon'){
   o.rotation=(turn*90+(flip?-1:1)*(o.rotation||0)+360)%360;
   o.mirror=!!o.mirror!==flip;
  }
  if(objects().some(old=>old.kind==='icon'&&Math.hypot(o.x-old.x,o.y-old.y)<(o.size+old.size)/2))overlaps=true;
 }
 if(overlaps&&!confirm('Шаблон пересекается с содержимым карты. Совпадающие клетки пола и рёбра будут заменены. Продолжить?'))return;
 currentDungeon.geometry=[...parts.values()];
 currentDungeon.rooms.push(...added);currentDungeon.objects.push(...items);
 save();redraw();
}
document.addEventListener('keydown',e=>{
 if(e.key==='Escape'&&!gesture&&!$('dialog').open&&['capture','stamp'].includes(tool))cancelTemplate();
});
