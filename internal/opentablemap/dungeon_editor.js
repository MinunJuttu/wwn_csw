'use strict';

const defaultGrid={step:50,x:0,y:0,color:'#514536',opacity:35,visible:false,snap:false,scale:5,unit:'ft'};
let dungeonBytes=0;
function updateDungeonUsage(){
 const box=$('dungeon-usage');
 if(!box||!currentDungeon)return;
 const mib=dungeonBytes/1048576,warn=mib>=8;
 box.classList.toggle('usage-warning',warn);
 box.textContent='На сервере '+(mib<.01?Math.ceil(dungeonBytes/1024)+' КиБ':mib.toFixed(2).replace('.',',')+' МиБ')+' из 10 МиБ';
 if(warn)node('strong',box,'','Занято '+Math.floor(mib*10)+'% объёма карты');
}
function limitText(input,limit){
 const validate=()=>input.setCustomValidity(input.value.length>limit&&[...input.value].length>limit?'Допустимо до '+limit+' символов':'');
 input.addEventListener('input',validate);validate();
}
let floorImage=null,alignment=null,inspecting=false,fitBoard=false;
const compactEditor=matchMedia('(max-width: 1000px)');
function gridSettings(){return {...defaultGrid,...currentDungeon?.grid}}
function snapPosition(point){
 if(!currentDungeon?.grid?.snap)return point;
 const g=gridSettings();
 return point.map((v,i)=>{
  const offset=i?g.y:g.x;
  return offset+(Math.floor((v-offset)/g.step)+.5)*g.step;
 });
}

// Canvas and SVG share logical map coordinates and a single viewport transform.
let floorFrame=0;
function drawFloor(){
 if(!floorFrame)floorFrame=requestAnimationFrame(paintFloor);
}
function paintFloor(){
 floorFrame=0;
 const canvas=$('floor');
 canvas.hidden=!currentDungeon||backgroundLoading;
 if(canvas.hidden){
  if(!currentDungeon&&canvas.width)canvas.width=0;
  return;
 }
 const w=svg.clientWidth,h=svg.clientHeight,ratio=Math.min(2,devicePixelRatio);
 if(!w||!h)return;
 if(canvas.width!==Math.round(w*ratio))canvas.width=Math.round(w*ratio);
 if(canvas.height!==Math.round(h*ratio))canvas.height=Math.round(h*ratio);
 const c=canvas.getContext('2d');
 c.setTransform(ratio,0,0,ratio,0,0);c.clearRect(0,0,w,h);
 c.save();c.translate(tx,ty);c.scale(zoom,zoom);
 const l=Math.max(0,-tx/zoom),r=Math.min(W,(w-tx)/zoom);
 const t=Math.max(0,-ty/zoom),b=Math.min(H,(h-ty)/zoom);
 if(l>=r||t>=b){c.restore();return}
 c.beginPath();c.rect(l,t,r-l,b-t);c.clip();
 c.fillStyle='#fffcf4';c.fillRect(l,t,r-l,b-t);
 if(floorImage&&!hiddenLayers.has('background')){
  const sx=floorImage.naturalWidth/W,sy=floorImage.naturalHeight/H;
  c.drawImage(floorImage,l*sx,t*sy,(r-l)*sx,(b-t)*sy,l,t,r-l,b-t);
 }
 const g=gridSettings();
 if(!hiddenLayers.has('architecture')){
 // Floor rectangles and wall segments are stored in map units.
 for(const part of currentDungeon.geometry||[]){
  if(part.kind==='floor'&&part.x+part.w>=l&&part.x<=r&&part.y+part.h>=t&&part.y<=b){
   c.fillStyle=part.color||'#fff';c.fillRect(part.x,part.y,part.w,part.h);
  }
 }
 for(const wall of currentDungeon.geometry||[]){
  const pad=(wall.thickness||4)/2;
  if(wall.kind!=='wall'||wall.axis||Math.max(wall.x,wall.x2)+pad<l||Math.min(wall.x,wall.x2)-pad>r||Math.max(wall.y,wall.y2)+pad<t||Math.min(wall.y,wall.y2)-pad>b)continue;
  c.strokeStyle='#302b26';c.lineWidth=wall.thickness||4;
  c.beginPath();c.moveTo(wall.x,wall.y);c.lineTo(wall.x2,wall.y2);c.stroke();
 }
 drawConstruction(c,g,l,t,r,b);
 }
 if(g.visible&&Number.isFinite(g.step)&&g.step*zoom>=3&&!alignment){
  c.strokeStyle=g.color;c.globalAlpha=g.opacity/100;c.lineWidth=1/zoom;c.beginPath();
  const first=(edge,offset)=>edge+((offset-edge)%g.step+g.step)%g.step;
  for(let x=first(l,g.x);x<=r;x+=g.step){c.moveTo(x,t);c.lineTo(x,b)}
  for(let y=first(t,g.y);y<=b;y+=g.step){c.moveTo(l,y);c.lineTo(r,y)}
  c.stroke();
 }
 c.globalAlpha=1;drawRooms(c,g);
 if(alignment?.start){
  c.fillStyle='#a53820';c.beginPath();c.arc(...alignment.start,5/zoom,0,Math.PI*2);c.fill();
 }
 c.restore();
}
function updateGrid(values){
 const next={...gridSettings(),...values};
 if(Math.max(currentDungeon.width,currentDungeon.height)>200*next.step){
  status('Сетка превышает 200 × 200 клеток. Увеличьте шаг.','error');tools();return;
 }
 currentDungeon.grid=next;drawFloor();save();
 if(tool==='door'&&('scale' in values||'unit' in values))tools();
}
function alignPoint(p){
 if(!alignment.start){
  alignment.start=p;drawFloor();
  $('map-notice').textContent='Теперь нажмите второй узел на той же горизонтали или вертикали';
  return;
 }
 const [x,y]=alignment.start,dx=Math.abs(x-p[0]),dy=Math.abs(y-p[1]);
 const step=Math.max(dx,dy)/alignment.count;
 if(step<2||step>32768||Math.min(dx,dy)>Math.max(3/zoom,step*.2)){
  $('map-notice').textContent='Выберите второй узел в том же ряду или столбце';return;
 }
 cancelAlignment();
 updateGrid({x,y,step,visible:true});tools();
}
function cancelAlignment(){
 if(!alignment)return;
 alignment=null;$('map-notice').hidden=true;drawFloor();
}
function gridPanel(){
 const parent=sectionBox('Квадратная сетка','square-grid'),g=gridSettings();
 const row=node('div',parent,'grid-fields');
 for(const [key,label] of [['visible','Показать'],['snap','Привязка']]){
  const l=node('label',row,'grid-check'),input=node('input',l);
  input.type='checkbox';input.checked=g[key];input.onchange=()=>updateGrid({[key]:input.checked});
  node('span',l,'',label);
 }
 for(const [key,label,min,max] of [['step','Шаг, пикс.',2,32768],['opacity','Видимость, %',0,100],['x','Сдвиг X',-32768,32768],['y','Сдвиг Y',-32768,32768],['scale','Клетка',.01,10000]]){
  const input=field(label,'number',+g[key].toFixed(4),v=>{
   if(!input.checkValidity()||!v){input.value=gridSettings()[key];return}
   updateGrid({[key]:Number(v)});
  },row);
  input.min=min;input.max=max;input.step='any';
 }
 select('Единицы',[['ft','Футы'],['m','Метры']],unit=>updateGrid({unit}),row).value=g.unit;
 colorField('Цвет сетки',g.color,color=>updateGrid({color}),parent);
 node('p',parent,'muted','Привязка к центру клетки работает и при скрытой сетке.');
 if(lockedLayers.has('architecture')){
  for(const input of parent.querySelectorAll('input[type=number]'))input.disabled=true;
 }
 if(currentDungeon.image&&canChangeLayer('architecture')&&canChangeLayer('background')){
  const n=field('Клеток между точками','number',alignment?.count||1,()=>{},parent);
  n.max=200;n.required=true;
  button(alignment?'Отменить выравнивание':'Выровнять по двум точкам',()=>{
   if(alignment){cancelAlignment();tools();return}
   if(!n.reportValidity())return;
   alignment={count:Number(n.value)};clearSelection();tool='select';
   $('map-notice').hidden=false;$('map-notice').textContent='Нажмите первый узел сетки на изображении';
   redraw();drawFloor();
  },parent);
 }
 return parent.closest('section');
}
function setupEditor(){
 compactEditor.onchange=syncPanel;
 document.addEventListener('keydown',e=>{if(e.key==='Escape'&&gesture?.kind==='build')finishBuild(true);if(e.key==='Escape'&&alignment){cancelAlignment();tools()}});
 let width=0,height=0;
 new ResizeObserver(()=>{
  const w=svg.clientWidth,h=svg.clientHeight;
  if(!w||!h)return;
  if(state&&assets&&!backgroundLoading){
   if(fitBoard)fit();
   else if(width&&height){tx+=(w-width)/2;ty+=(h-height)/2;transform()}
   closeMapTip();
   for(const {box} of floating.values())clampFloating(box);
  }
  width=w;height=h;
 }).observe(svg);
}

// One draft per editing session. A second tab must never overwrite the first one's draft.
let draftDB,draftKey,saveTimer,flight=null,retryDelay=2000;
const unsentTexts=new Set();
let edits=[],diskQueue=Promise.resolve(),storageFailed=false;
function openDraftDB(name){
 return new Promise((resolve,reject)=>{
  const req=indexedDB.open(name,1);
  req.onupgradeneeded=()=>req.result.createObjectStore('drafts',{keyPath:'key'});
  req.onsuccess=()=>resolve(req.result);
  req.onerror=()=>reject(req.error);
 });
}
async function draftOperation(fn,database){
 const db=await (database??(draftDB??=openDraftDB('opentablemap-dungeons')));
 return new Promise((resolve,reject)=>{
  const tx=db.transaction('drafts','readwrite');
  const req=fn(tx.objectStore('drafts'));
  tx.oncomplete=()=>resolve(req.result);
  tx.onabort=()=>reject(tx.error);
 });
}
function mergeEdits(batches){
 const parts=new Map(),texts=new Map(),included=new Set();
 for(const change of batches.flat()){
  parts.set(change.kind+':'+change.id,change);
  if(change.text!==undefined)texts.set(descriptionRef(change),change.text);
 }
 return [...parts.values()].map(c=>{
  const ref=descriptionRef(c);
  if(included.has(ref)){const {text,...part}=c;return part}
  if(unsentTexts.has(ref)&&!texts.has(ref))texts.set(ref,descriptions.get(ref));
  if(!texts.has(ref))return c;
  const text=texts.get(ref);included.add(ref);
  return {...c,text};
 });
}
function descriptionRef(c){return (c.kind==='objects'?c.body?.note:c.body)?.description?.ref}
function persistDraft(){
 const key=draftKey;
 const draft=edits.length?{key,id:dungeonId,rev:dungeonRev,name:currentDungeon.name,changes:mergeEdits(edits),date:Date.now()}:null;
 diskQueue=diskQueue.then(()=>draftOperation(store=>draft?store.put(draft):store.delete(key))).catch(()=>{
  storageFailed=true;
  if(edits.length)status('Локальное сохранение недоступно. Не закрывайте вкладку.','error');
 });
 return diskQueue;
}
function scheduleUpload(delay){
 clearTimeout(saveTimer);
 saveTimer=setTimeout(flushDungeon,delay);
}
function saveDungeon(record,items){
 if(failed)return;
 const changes=dungeonChanges(items);
 if(!changes.length)return;
 const patch=items?objectChanges(dungeonBase,items):null;
 if(record){
  const changeset=clone(patch??diff(dungeonBase,currentDungeon));
  changeset.play=playing();
  pushAction(undoStack,changeset);redoStack=[];
 }
 for(const c of changes)if(c.text!==undefined)unsentTexts.add(descriptionRef(c));
 dungeonBase=patch?apply(dungeonBase,patch):clone(currentDungeon);edits.push(changes);
 status('Несохранённые изменения','busy');
 persistDraft();
 if(!dungeonRev||!record&&changes.some(c=>c.kind==='meta'))return flushDungeon();
 scheduleUpload(2000);
}
function flushDungeon(){
 if(flight)return flight;
 if(!edits.length||failed)return;
 clearTimeout(saveTimer);
 const count=edits.length,changes=mergeEdits(edits);
 flight=uploadChanges(changes,count).finally(()=>{flight=null;updateHistoryButtons()});
 return flight;
}
async function uploadChanges(changes,count){
 status('Сохранение…','busy');
 try{
  const r=await fetch(B+'/api/dungeons'+queryID(),{
   method:'PATCH',headers:{'Content-Type':'application/json','X-Map-Write':'1'},
   body:JSON.stringify({rev:dungeonRev,changes}),signal:AbortSignal.timeout(20000)
  });
  if(r.status>=500||r.status===429)throw Error();
  if(r.status===413){
   const reason=(await r.text()).trim();
   status(reason+'. Отмените или исправьте правку.','error');
   if(edits.length>count)scheduleUpload(2000);
   return;
  }
  if(!r.ok){
   const message=r.status===409?'Подземелье изменено в другой вкладке. Сверьте локальную копию с серверной.':'Сервер отклонил изменения. Скачайте локальную копию.';
   stopDungeonSave(message);return;
  }
  const saved=await r.json();dungeonRev=saved.rev;dungeonBytes=saved.bytes;updateDungeonUsage();
  for(const c of changes)if(c.text!==undefined)unsentTexts.delete(descriptionRef(c));
  edits.splice(0,count);retryDelay=2000;
  await persistDraft();
  if(edits.length)scheduleUpload(2000);
  else status('Изменения сохранены','ok');
 }catch{
  status(storageFailed?'Нет связи. Не закрывайте вкладку.':'Нет связи. Повторим сохранение автоматически.','error');
  scheduleUpload(retryDelay);retryDelay=Math.min(30000,retryDelay*2);
 }
}
window.addEventListener('online',()=>{if(edits.length)flushDungeon()});
window.addEventListener('beforeunload',event=>{
 if(storageFailed&&edits.length){event.preventDefault();event.returnValue=true}
});
function applyDraft(d,changes,local=true){
 for(const change of changes){
  const {kind,body,id:key,text}=change;
  if(local&&text!==undefined){descriptions.set(descriptionRef(change),text);unsentTexts.add(descriptionRef(change))}
  if(kind==='meta'){
   if(!local)for(const k of Object.keys(d))if(!['objects','types','rooms','geometry'].includes(k))delete d[k];
   Object.assign(d,body);continue;
  }
  const items=d[kind],index=items.findIndex(o=>o.id===key);
  if(index<0){if(body)items.push(body)}
  else if(body)items[index]=body;
  else items.splice(index,1);
 }
}
async function resumeDraft(key){
 if(pending||currentDungeon)return;
 pending++;
 try{
  const draft=await draftOperation(store=>store.get(key));
  if(!draft){tools();return}
  const data=draft.rev?await mapJSON('dungeons?id='+encodeURIComponent(draft.id)):{rev:0,body:{id:draft.id,objects:[],types:[],geometry:[],rooms:[]}};
  await loadDungeonAssets();
  selectDungeon(data.body,draft.rev,data.bytes);
  draftKey=key;edits=[draft.changes];
  applyDraft(currentDungeon,clone(draft.changes));dungeonBase=clone(currentDungeon);
  dungeonMode='edit';redraw();
  if(data.rev!==draft.rev){stopDungeonSave('Серверная версия изменилась. Сверьте её с локальным черновиком.');return}
  await flushDungeon();
 }catch{status('Не удалось восстановить черновик','error')}
 finally{pending--;updateHistoryButtons()}
}
async function listDrafts(parent){
 try{
  const drafts=await draftOperation(store=>store.getAll());
  if(!parent.isConnected)return;
  for(const d of drafts){
   const box=node('div',parent,'draft-item');
   node('strong',box,'','Черновик • '+d.name);
   node('small',box,'muted',new Date(d.date).toLocaleString('ru-RU'));
   button('Восстановить',()=>resumeDraft(d.key),box);
   button('Удалить черновик',async()=>{
    if(!confirm('Удалить локальные изменения без восстановления?'))return;
    await draftOperation(store=>store.delete(d.key));box.remove();
   },box);
  }
 }catch{node('p',parent,'muted','Хранилище черновиков недоступно.')}
}
