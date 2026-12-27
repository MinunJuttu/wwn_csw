'use strict';
const B='/opentablemap', $=id=>document.getElementById(id), svg=$('map'), world=$('world'), layer=$('objects'), panel=$('panel');
let state,rev,assets,mode='view',tool='select',selected=null,choice='',terrainChoice='',zoom=1,tx=0,ty=0,W=1000,H=700,gesture=null,history=null,queue=Promise.resolve(),failed=false;
const id=()=>crypto.randomUUID(), clone=x=>JSON.parse(JSON.stringify(x)), url=p=>{
 const version=assets?.versions[p];
 return B+'/assets/'+p.split('/').map(encodeURIComponent).join('/')+(version?'?v='+version:'');
};
function el(tag,attrs={},parent){const e=document.createElementNS('http://www.w3.org/2000/svg',tag);for(const [k,v] of Object.entries(attrs))e.setAttribute(k,v);if(parent)parent.append(e);return e}
function status(s,tone='neutral'){$('status').textContent=s;$('status').dataset.tone=tone;updateHistoryButtons()}
function connection(s,tone='neutral'){$('connection').textContent=s;$('connection').dataset.tone=tone}
// Workspace preferences are local to the tab, never part of shared map state.
const layerLabels={text:'Подписи',icon:'Иконки',stroke:'Рисунки и маршруты',hex:'Местность',faction:'Фракции'};
const visibility=Object.fromEntries(Object.keys(layerLabels).map(k=>[k,true]));
const layerKey=o=>o.scope==='faction'?'faction':o.kind==='arrow'?'stroke':o.kind;
const visible=o=>currentDungeon?!hiddenLayers.has(boardLayer(o)):visibility[layerKey(o)]!==false;
const collapsed=new Set();let panelCollapsed=false;
function updateHistoryButtons(){const blocked=!state||mode==='view'||!!history||!!pending||!!gesture||failed||$('dialog').open;$('undo').disabled=blocked||!gameHistoryAllowed(undoStack.at(-1));$('redo').disabled=blocked||!gameHistoryAllowed(redoStack.at(-1))}
function refreshLayerMenu(){
 $('layer-hex').nextElementSibling.textContent=mode==='dungeon'?'Области комнат':'Местность';
 for(const [k,v] of Object.entries(visibility))$('layer-'+k).checked=v;$('layers-count').textContent=Object.values(visibility).filter(Boolean).length+'/5';boardLayerMenu()}
function changeLayer(k,value){if(gesture){refreshLayerMenu();return}visibility[k]=value;clearSelection();$('tip').hidden=true;refreshLayerMenu();redraw()}
function setupWorkspace(){
 setupEditor();
 for(const [k,label] of Object.entries(layerLabels)){const l=node('label',$('layer-options'),'layer-choice');const i=node('input',l);i.type='checkbox';i.id='layer-'+k;i.checked=true;i.onchange=()=>changeLayer(k,i.checked);node('span',l,'',label)}
 $('show-layers').onclick=()=>{if(gesture)return;if(currentDungeon)hiddenLayers.clear();else for(const k of Object.keys(visibility))visibility[k]=true;refreshLayerMenu();redraw()};
 $('undo').onclick=()=>undo();$('redo').onclick=()=>undo(true);
 $('zoom-in').onclick=()=>zoomAt(1.25,svg.clientWidth/2,svg.clientHeight/2);$('zoom-out').onclick=()=>zoomAt(.8,svg.clientWidth/2,svg.clientHeight/2);
 setupAtlas();
 document.addEventListener('pointerdown',e=>{if(!e.target.closest('#layers-menu'))$('layers-menu').open=false});document.addEventListener('keydown',e=>{if(e.key==='Escape')$('layers-menu').open=false});
}
function showRequiredLayer(k){if(currentDungeon)return;if(visibility[k]===false){visibility[k]=true;refreshLayerMenu()}}
function activateTool(k){if(gesture)return;if(k!=='stamp')stampPreview=null;cardFocus=null;cancelAlignment();tool=k;clearSelection();const key=mode==='faction'?'faction':['brush','arrow'].includes(k)?'stroke':k;if(k!=='select')showRequiredLayer(key);redraw()}

// Changes are recorded per object / field, not as whole-map undo snapshots.
let baseline,undoStack=[],redoStack=[],pending=0,refreshing=false,needsRefresh=false;
const equal=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
function diff(a,b,path=[]){if(equal(a,b))return [];if(path.length===1&&path[0]==='factionInitiative')return [{path,before:a,after:b}];if(a&&b&&typeof a==='object'&&typeof b==='object'&&!Array.isArray(a)&&!Array.isArray(b)){return [...new Set([...Object.keys(a),...Object.keys(b)])].flatMap(k=>diff(a[k],b[k],[...path,k]))}if(Array.isArray(a)&&Array.isArray(b)&&[...a,...b].every(x=>x&&typeof x.id==='string')){const left=new Map(a.map(x=>[x.id,x])),right=new Map(b.map(x=>[x.id,x]));return [...new Set([...left.keys(),...right.keys()])].flatMap(k=>diff(left.get(k),right.get(k),[...path,{id:k}]))}return [{path,before:a,after:b}]}
function apply(body,changes,reverse=false){const out=clone(body);for(const c of changes){let parent=out;for(const k of c.path.slice(0,-1)){parent=typeof k==='object'?parent?.find(x=>x.id===k.id):parent?.[k];if(parent==null)throw Error('Объект изменён другим участником')}const k=c.path.at(-1),idx=typeof k==='object'?parent.findIndex(x=>x.id===k.id):k;const current=parent[idx],from=reverse?c.after:c.before,to=reverse?c.before:c.after;if(!equal(current,from))throw Error('Конфликт: объект уже изменён другим участником');if(typeof k==='object'){if(to===undefined)parent.splice(idx,1);else if(idx<0)parent.push(clone(to));else parent[idx]=clone(to)}else if(to===undefined)delete parent[idx];else parent[idx]=clone(to)}return out}
async function readState(){const r=await fetch(B+'/api/state');if(!r.ok)throw Error('Ошибка загрузки');return r.json()}
function redraw(){refreshLayerMenu();if(selected&&!picked().some(o=>o.id===selected))clearSelection();render();tools()}
function save(record=true){if(currentDungeon)return saveDungeon(record);const changes=diff(baseline,state);if(!changes.length)return queue;baseline=clone(state);pending++;status('Сохранение…','busy');queue=queue.then(async()=>{if(failed)return;for(let i=0;i<5;i++){const remote=await readState(),body=apply(remote.body,changes);const r=await fetch(B+'/api/state',{method:'PUT',headers:{'Content-Type':'application/json','X-Map-Write':'1'},body:JSON.stringify({rev:remote.rev,body})});if(r.status===409)continue;if(!r.ok)throw Error('Ошибка сохранения');rev=(await r.json()).rev;if(record){undoStack.push(changes);redoStack=[]}return}throw Error('Слишком много одновременных изменений')}).catch(e=>{failed=true;status(e.message,'error');const a=document.createElement('a');a.href=URL.createObjectURL(new Blob([JSON.stringify(state)],{type:'application/json'}));a.download='map-recovery.json';a.click();redraw()}).finally(()=>{pending--;if(!pending&&!failed){status('Изменения сохранены','ok');needsRefresh=true;checkRevisions({world:rev})}updateHistoryButtons()});return queue}

async function undo(redo=false){if(mode==='view'||history||pending||gesture||failed||$('dialog').open)return;const src=redo?redoStack:undoStack,dst=redo?undoStack:redoStack,c=src.at(-1);if(!gameHistoryAllowed(c))return;closeMapTip();try{if(currentDungeon)currentDungeon=apply(currentDungeon,c,!redo);else state=apply(state,c,!redo);clearSelection();src.pop();dst.push(c);redraw();await save(false)}catch(e){status(e.message,'error')}}
document.addEventListener('keydown',e=>{if(e.target.closest('input,textarea,select,[contenteditable],.floating-rule')||$('dialog').open)return;if((e.metaKey||e.ctrlKey)&&['z','y'].includes(e.key.toLowerCase())){e.preventDefault();undo(e.shiftKey||e.key.toLowerCase()==='y')}});
document.addEventListener('keydown',e=>{if(e.target.closest('input,textarea,select,[contenteditable],.floating-rule')||$('dialog').open||history||mode==='view'||!state||!target())return;const k=e.key.toLowerCase();if((e.metaKey||e.ctrlKey)&&k==='g'){e.preventDefault();groupAction(e.shiftKey)}else if(k==='escape'&&$('tip').hidden){clearSelection();redraw()}else if(k==='delete'||k==='backspace'){e.preventDefault();deletePicked()}});
async function editText(o){const v=await ask('Изменить подпись',[['text','Текст','textarea',o.text]]);if(v){o.text=v.text;save();redraw()}}
let lastTextClick=null;
let stream,streamOnline=false,checkTimer,backoff=2000;
let dungeonList=[],catalogRev=-1,currentDungeon=null,dungeonBase=null,dungeonRev=0;
const descriptions=new Map();
let dungeonRecovery=null;
const queryID=()=>'?id='+encodeURIComponent(dungeonId||'');
async function mapJSON(path){
 const r=await fetch(B+'/api/'+path);
 if(!r.ok)throw Error('Не удалось загрузить данные карты');
 return r.json();
}
function busy(){
 return failed||pending||edits.length||gesture||alignment||$('dialog').open||$('inspector').querySelector('input:focus,textarea:focus,select:focus,.font-picker[open]')||panel.querySelector('input:focus,textarea:focus,select:focus,.font-picker[open]');
}
function scheduleCheck(){
 clearTimeout(checkTimer);
 checkTimer=setTimeout(()=>{checkTimer=null;checkRevisions()},streamOnline?750:backoff);
 if(!streamOnline)backoff=Math.min(30000,backoff*2);
}
async function checkRevisions(snapshot){
 const source=stream;
 if(failed)return;
 if(refreshing||busy()){scheduleCheck();return}
 refreshing=true;
 try{
  const v=snapshot||await mapJSON('revisions'+queryID());
  if(source!==stream||busy()){scheduleCheck();return}
  if(mode==='dungeon'){
   if(v.templates!==templateRev){
    const list=await mapJSON('templates');
    if(source!==stream||busy()){scheduleCheck();return}
    applyTemplates(list,v.templates);
   }
   if(dungeonId&&v.id===dungeonId&&v.rev===0&&dungeonRev>0){
    showDeletedDungeon();return;
   }
   if(dungeonId&&v.id===dungeonId&&v.rev>dungeonRev){
    const data=await mapJSON('dungeons'+queryID());
    if(source!==stream||busy()||data.rev<=dungeonRev){scheduleCheck();return}
    currentDungeon=data.body;dungeonBase=clone(data.body);dungeonRev=data.rev;dungeonBytes=data.bytes;closeMapTip();
    undoStack=[];redoStack=[];redraw();
   }else if(!dungeonId&&catalogRev!==v.catalog){
    const list=await mapJSON('dungeons');
    if(source!==stream||busy()){scheduleCheck();return}
    dungeonList=list;catalogRev=v.catalog;tools();
   }
  }else if(v.world>rev||needsRefresh){
   const data=await readState();
   if(source!==stream||busy()||data.rev<rev){scheduleCheck();return}
   state=data.body;baseline=clone(state);rev=data.rev;needsRefresh=false;redraw();
   status('Все изменения сохранены','ok');
  }
  connection(streamOnline?'Онлайн':'Опрос сервера',streamOnline?'ok':'neutral');
 }catch(e){connection('Нет ответа сервера','error');scheduleCheck()}
 finally{refreshing=false;if(!streamOnline&&source===stream&&!checkTimer)scheduleCheck()}
}
function connect(){
 stream?.close();clearTimeout(checkTimer);checkTimer=null;backoff=2000;
 const source=stream=new EventSource(B+'/api/events'+queryID());
 streamOnline=false;
 source.onopen=()=>{if(source===stream){clearTimeout(checkTimer);checkTimer=null;streamOnline=true;backoff=2000;connection('Онлайн','ok')}};
 source.onmessage=e=>{if(source===stream)checkRevisions(JSON.parse(e.data))};
 source.onerror=()=>{
  if(source!==stream)return;
  streamOnline=false;connection('Переподключение…','busy');
  if(!checkTimer)scheduleCheck();
 };
}
function activeDungeon(){return currentDungeon}
function selectDungeon(d=null,version=0,bytes=0){
 textureImages.clear();
 dungeonBytes=bytes;
 cardFocus=null;roomSearch='';stampPreview=null;
 resetPanels();
 cancelAlignment();unsentTexts.clear();draftKey=id();retryDelay=2000;dungeonId=d?.id||null;currentDungeon=d;dungeonRev=version;dungeonBase=version?clone(d):null;
 descriptions.clear();undoStack=[];redoStack=[];tool='select';dungeonMode='play';terrainChoice='';
 clearSelection();$('tip').hidden=true;connect();
}
async function openDungeon(key){
 if(pending||failed)return;
 pending++;
 try{
  const data=await mapJSON('dungeons?id='+encodeURIComponent(key));
  selectDungeon(data.body,data.rev,data.bytes);redraw();
 }catch(e){status(e.message,'error')}
 finally{pending--;updateHistoryButtons()}
}
async function fullDescription(value){
 if(!value?.ref)return value||'';
 const d=currentDungeon;
 if(!descriptions.has(value.ref)){
  const text=await mapJSON('dungeons'+queryID()+'&ref='+encodeURIComponent(value.ref));
  if(d!==currentDungeon)throw Error('Карта изменилась. Откройте описание ещё раз.');
  descriptions.set(value.ref,text);
 }
 return descriptions.get(value.ref);
}
function showDescription(container,value,event){
 if(!value?.ref){formatRich(container,value||'');return}
 container.textContent='Загрузка…';
 fullDescription(value).then(text=>{
  if(!container.isConnected)return;
  container.replaceChildren();formatRich(container,text);
  if(event)positionTip(event);
 }).catch(e=>container.textContent=e.message);
}
function dungeonChanges(){
 const parts=[],d=currentDungeon;
 function add(kind,key,body,old){
  if(equal(body,old))return;
  const change={kind,id:key,body:body??null};
  const owner=kind==='objects'?body?.note:body;
  const prior=kind==='objects'?old?.note:old;
  if(typeof owner?.description==='string'){
   const text=owner.description;
   if(prior?.description?.ref&&descriptions.get(prior.description.ref)===text)owner.description=prior.description;
   else{
    const ref=id();descriptions.set(ref,text);owner.description={ref};change.text=text;
   }
   if(kind==='meta')d.description=owner.description;
  }
  if(!equal(body,old))parts.push(change);
 }
 const meta=({objects,types,geometry,rooms,...fields})=>fields;
 add('meta',d.id,meta(d),dungeonBase&&meta(dungeonBase));
 for(const kind of ['objects','types','geometry','rooms']){
  const old=new Map((dungeonBase?.[kind]||[]).map(o=>[o.id,o]));
  for(const item of d[kind]||[]){add(kind,item.id,item,old.get(item.id));old.delete(item.id)}
  for(const [key,item] of old)add(kind,key,null,item);
 }
 return clone(parts);
}
function stopDungeonSave(message){
 failed=true;status(message,'error');
 const backup={rev:dungeonRev,body:currentDungeon,descriptions:Object.fromEntries(descriptions)};
 const link=document.createElement('a');
 link.href=URL.createObjectURL(new Blob([JSON.stringify(backup)],{type:'application/json'}));
 link.download='dungeon-recovery.json';link.click();
 dungeonRecovery={link,message};redraw();
}

function transform(){drawFloor();world.setAttribute('transform',`translate(${tx} ${ty}) scale(${zoom})`);$('zoom-value').textContent=Math.round(zoom*100)+'%'}
function zoomAt(factor,x,y){fitBoard=false;const px=(x-tx)/zoom,py=(y-ty)/zoom;zoom=Math.max(.02,Math.min(20,zoom*factor));tx=x-px*zoom;ty=y-py*zoom;$('tip').hidden=true;transform();if(state)render()}
function fit(){fitBoard=true;zoom=Math.min(svg.clientWidth/W,svg.clientHeight/H);tx=(svg.clientWidth-W*zoom)/2;ty=(svg.clientHeight-H*zoom)/2;transform();if(state)render()}
function point(e){const r=svg.getBoundingClientRect();return [(e.clientX-r.left-tx)/zoom,(e.clientY-r.top-ty)/zoom]}
function objects(){if(mode==='dungeon')return activeDungeon()?.objects||[];return [...state.objects.filter(o=>!history||!history.objects.some(h=>h.id===o.id)),...(mode==='exp'&&state.draft&&!history?state.draft.objects:[]),...(history?history.objects:[])]}
function target(){return mode==='dungeon'?activeDungeon()?.objects:mode==='exp'?state.draft?.objects:state.objects}
function editable(o){return !history&&(mode==='dungeon'&&dungeonMode==='edit'&&canChangeLayer(boardLayer(o))&&!!activeDungeon()?.objects.includes(o)||mode==='edit'&&state.objects.includes(o)&&o.scope!=='faction'||mode==='faction'&&state.objects.includes(o)&&o.scope==='faction'||mode==='exp'&&state.draft?.objects.includes(o))}
let multi=new Set();
function members(o){return o.groupId?target().filter(x=>editable(x)&&x.groupId===o.groupId&&['text','icon'].includes(x.kind)):[o]}
function duplicateObjects(items){const groups=new Map();return items.map(o=>{const n=clone(o);n.id=id();if(n.party)delete n.party;delete n.link;if(o.groupId){if(!groups.has(o.groupId))groups.set(o.groupId,id());n.groupId=groups.get(o.groupId)}return n})}
function picked(){return target()?.filter(o=>editable(o)&&visible(o)&&(multi.has(o.id)||o.id===selected))||[]}
function clearSelection(){selected=null;multi.clear()}
function groupAction(split=false){if(history||mode==='view'||!target()||gesture||failed)return;const a=picked();if(!a.length||a.some(o=>o.party||!['text','icon'].includes(o.kind)))return;const all=[...new Set(a.flatMap(members))];if(!split&&all.length<2)return;const key=id();for(const o of all){if(split)delete o.groupId;else o.groupId=key}multi=new Set(all.map(o=>o.id));selected=all.find(visible)?.id||null;save();redraw()}
function deletePicked(){if(history||mode==='view'||!target()||gesture||failed)return;const ids=new Set(picked().flatMap(members).map(o=>o.id));const a=target();for(let i=a.length-1;i>=0;i--)if(ids.has(a[i].id))a.splice(i,1);clearSelection();save();redraw()}
function editingTypes(){return mode==='edit'||mode==='dungeon'&&dungeonMode==='edit'}
function mapTypes(){return mode==='dungeon'?activeDungeon()?.types||[]:state.types||[]}
function render(){
 layer.replaceChildren();if(!state)return;
 const defs=el('defs',{},layer);
 for(const o of objects().filter(visible).sort((a,b)=>(a.kind==='hex'?0:a.scope==='faction'?2:1)-(b.kind==='hex'?0:b.scope==='faction'?2:1))){
  const g=el('g',{'data-id':o.id},layer);
  if(o.kind==='hex'){
   const w=o.w/2,h=o.h/2,show=editingTypes(),attrs={fill:show?'#86b7a233':'transparent',stroke:show?'#538c78':'none','stroke-width':1.5,'vector-effect':'non-scaling-stroke'};
   if(mode==='dungeon')el('rect',{x:o.x-w,y:o.y-h,width:o.w,height:o.h,...attrs},g);else el('polygon',{points:[[-w,0],[-w/2,-h],[w/2,-h],[w,0],[w/2,h],[-w/2,h]].map(([x,y])=>`${x+o.x},${y+o.y}`).join(' '),...attrs},g);
   if(show&&tool==='hex'){const t=el('text',{x:o.x,y:o.y,'text-anchor':'middle','dominant-baseline':'central','font-size':Math.max(1,Math.min(o.h/4,o.w/Math.max(5,(mapTypes().find(t=>t.id===o.type)?.name||'').length)*1.5)),fill:'#17362b',stroke:'#fff','stroke-width':2,'paint-order':'stroke','pointer-events':'none'},g);t.textContent=mapTypes().find(t=>t.id===o.type)?.name||'Без типа'}
  }else if(o.kind==='text'){
   const t=el('text',{x:o.x,y:o.y,fill:o.color||'#222222','font-size':o.size,'font-family':o.font||'sans-serif',stroke:'#222','stroke-width':0.7,'paint-order':'stroke'},g);
   String(o.text||'').split('\n').forEach((line,i)=>{const span=el('tspan',{x:o.x,dy:i?'1.2em':'0'},t);span.textContent=line||' '});
  }else if(o.kind==='icon'){
   const box={x:o.x-o.size/2,y:o.y-o.size/2,width:o.size,height:o.size};
   if(o.rotation||o.mirror)g.setAttribute('transform',`translate(${o.x} ${o.y}) rotate(${o.rotation||0}) scale(${o.mirror?-1:1} 1) translate(${-o.x} ${-o.y})`);
   const missing=()=>{
    el('rect',{...box,fill:'#fff4e5',stroke:'#9a3412'},g);
    el('text',{x:o.x,y:o.y+o.size*.25,'text-anchor':'middle','font-size':o.size*.7,fill:'#9a3412'},g).textContent='?';
    el('title',{},g).textContent='Нет файла: '+o.path;
   };
   if(!assets?.versions[o.path])missing();
   else{
    let parent=g;
    if(o.color){
     const maskId='icon-mask-'+o.id;
     parent=el('mask',{id:maskId,maskUnits:'userSpaceOnUse',...box},defs);
     parent.style.maskType='alpha';
     el('rect',{...box,fill:o.color,mask:`url(#${maskId})`},g);
    }
    el('image',{...box,href:url(o.path)},parent).onerror=missing;
   }
   el('rect',{...box,fill:'transparent'},g);
  }else if(o.kind==='arrow'){const [a,b]=o.points;const dx=b[0]-a[0],dy=b[1]-a[1],len=Math.hypot(dx,dy);if(len>0){const u=dx/len,v=dy/len,h=Math.min(len*.8,Math.max(o.size*4,12)),w=h*.42;el('line',{x1:a[0],y1:a[1],x2:b[0]-u*h*.65,y2:b[1]-v*h*.65,stroke:o.color,'stroke-width':o.size,'stroke-linecap':'round'},g);el('polygon',{points:[b,[b[0]-u*h-v*w,b[1]-v*h+u*w],[b[0]-u*h+v*w,b[1]-v*h-u*w]].map(p=>p.join(',')).join(' '),fill:o.color},g)}}else if(o.kind==='stroke')el('polyline',{points:o.points.map(p=>p.join(',')).join(' '),fill:'none',stroke:o.color,'stroke-width':o.size,'stroke-linecap':'round','stroke-linejoin':'round'},g);
  if((selected===o.id||multi.has(o.id))&&editable(o)){
   const b=g.getBBox(),pad=3/zoom;el('rect',{x:b.x-pad,y:b.y-pad,width:b.width+2*pad,height:b.height+2*pad,fill:'none',stroke:'#2878c6','stroke-width':1.5,'vector-effect':'non-scaling-stroke','pointer-events':'none'},g);
   if(o.kind==='icon'&&selected===o.id&&tool==='select')for(const [sx,sy] of [[-1,-1],[0,-1],[1,-1],[-1,0],[1,0],[-1,1],[0,1],[1,1]]){const r=4.5/zoom;el('rect',{x:o.x+sx*o.size/2-r,y:o.y+sy*o.size/2-r,width:r*2,height:r*2,fill:'white',stroke:'#2878c6','stroke-width':1.5,'vector-effect':'non-scaling-stroke','data-resize':`${sx},${sy}`,class:'resize-handle'},g)}
  }
 }
 drawStamp();
}
function button(label,fn,parent=panel){const b=document.createElement('button');b.type='button';b.textContent=label;b.onclick=fn;parent.append(b);return b}
function node(tag,parent,cls,text){const n=document.createElement(tag);if(cls)n.className=cls;if(text!==undefined)n.textContent=text;parent.append(n);return n}
function sectionBox(title,key=title,parent=panel){const p=node('section',parent,'tool-section');p.dataset.section=key;const h=node('h3',p,'section-heading');const toggle=button('',()=>{const open=collapsed.has(key);if(open)collapsed.delete(key);else collapsed.add(key);sync()},h);toggle.className='section-toggle';node('span',toggle,'',title);const arrow=node('span',toggle,'section-chevron','');arrow.setAttribute('aria-hidden','true');const body=node('div',p,'section-body');const sectionId='section-'+Array.from(key).map(c=>c.codePointAt(0).toString(16)).join('-');body.id=sectionId;toggle.setAttribute('aria-controls',sectionId);function sync(){const open=!collapsed.has(key);body.hidden=!open;toggle.setAttribute('aria-expanded',String(open));arrow.textContent=open?'−':'+'}sync();return body}

function field(label,type,value,fn,parent=panel){const l=node('label',parent,'field');node('span',l,'field-label',label);const i=node('input',l);i.type=type;i.value=value;if(type==='number'){i.min='1';i.step='1'}i.onchange=()=>fn(i.value);return i}
let brushColor='#d95040',textColor='#222222',iconColor='',size=5,font='sans-serif',textSize=24,iconSize=40;
let iconFolder='',iconSearch='',searchScope='folder',iconScroll=0;
function select(label,values,fn,parent=panel){const l=node('label',parent,'field');node('span',l,'field-label',label);const s=node('select',l);for(const [v,t] of values){const o=node('option',s,'',t);o.value=v}s.onchange=()=>fn(s.value);return s}
function colorField(label,value,fn,parent=panel){const l=node('label',parent,'color-field');node('span',l,'field-label',label);const wrap=node('span',l,'color-control');const i=node('input',wrap);i.type='color';i.value=/^#[0-9a-f]{6}$/i.test(value||'')?value:'#222222';const sample=node('span',wrap,'color-swatch');const code=node('span',wrap,'color-code');const update=()=>{sample.style.background=i.value;code.textContent=i.value.toUpperCase()};update();if(!value){sample.style.background='repeating-linear-gradient(135deg,#ddd 0 5px,#fff 5px 10px)';code.textContent='Исходный цвет'}i.oninput=update;i.onchange=()=>{update();fn(i.value)};return i}
const fontId=p=>'mapfont'+Array.from(p).map(c=>c.codePointAt(0).toString(16)).join('_');
function fontPicker(value,fn,parent){const l=node('div',parent,'field');node('span',l,'field-label','Шрифт');const d=node('details',l,'font-picker');const summary=node('summary',d,'font-sample','несколько? один!');summary.style.fontFamily=value||'sans-serif';const list=node('div',d,'font-options');for(const [f,name] of [['sans-serif','Системный'],...assets.fonts.map(p=>[fontId(p),p.split('/').pop().replace(/\.[^.]+$/,'')])]){const b=button('',()=>{d.open=false;summary.style.fontFamily=f;for(const opt of list.children)opt.classList.toggle('active',opt===b);fn(f)},list);const sample=node('span',b,'font-sample','несколько? один!');sample.style.fontFamily=f;node('small',b,'',name);b.classList.toggle('active',f===value)}}
const dungeonCategories={architecture:'Архитектура',furniture:'Мебель',decor:'Декорации',monsters:'Монстры',traps:'Ловушки'};
function assetPreview(path){
 const thumb=path.replace(/^dungeons\//,'dungeons/previews/');
 return url(assets.versions[thumb]?thumb:path);
}
function assetName(path){
 return path.split('/').pop().replace(/-[0-9a-f]{16}\.webp$/,'').replace(/\.(svg|png|webp)$/i,'').replaceAll('_',' ');
}
let dungeonChoice='',dungeonLibrary=true;
function iconLayer(path){
 if(path.startsWith('dungeons/library/Существа/'))return 'monsters';
 const category=path.split('/')[1];
 return path.startsWith('dungeons/')&&['monsters','architecture'].includes(category)?category:'furniture';
}
function iconBrowser(parent,current=currentDungeon?dungeonChoice:choice,onPick=path=>{
 if(currentDungeon)dungeonChoice=path;else choice=path;
 if(tool!=='noteIcon')tool='icon';clearSelection();redraw();
}){
 const tabs=currentDungeon?node('div',parent,'region-tabs'):null;
 const content=node('div',parent,'icon-catalog');
 function draw(){
  tabs?.replaceChildren();content.replaceChildren();
  if(currentDungeon){
   for(const [value,title] of [[true,'Подземелья'],[false,'Мировая карта']]){
    const b=button(title,()=>{
     dungeonLibrary=value;iconFolder=iconSearch='';iconScroll=0;draw();
    },tabs);
    b.classList.toggle('active',value===dungeonLibrary);
    b.setAttribute('aria-pressed',String(value===dungeonLibrary));
   }
  }
  const dungeon=currentDungeon&&dungeonLibrary;
  const paths=dungeon?assets.dungeons.filter(p=>!/^dungeons\/(floors|walls)\//.test(p)):assets.icons;
  const category=p=>{
   const folders=p.split('/').slice(1,-1);
   if(dungeon&&folders[0]==='library')return folders[1];
   if(!dungeon)return folders.join('/');
   return Object.hasOwn(dungeonCategories,folders[0])?dungeonCategories[folders[0]]:folders[0]||'';
  };
  const folders=[...new Set(paths.map(category))].sort((a,b)=>a.localeCompare(b,'ru'));
  const label=f=>f||'Без папки';
  if(!folders.includes(iconFolder))iconFolder=folders[0]??'';
  select(dungeon?'Категория':'Папка иконок',folders.map(f=>[f,label(f)]),v=>{iconFolder=v;iconScroll=0;update()},content).value=iconFolder;
  const search=field('Поиск','search',iconSearch,()=>{},content);search.placeholder=dungeon?'Название файла или категория':'Название файла';
  select('Область поиска',[['all','По всем папкам'],['folder','По текущей папке']],v=>{searchScope=v;iconScroll=0;update()},content).value=searchScope;
  const grid=node('div',content,'icon-grid');grid.onscroll=()=>{iconScroll=grid.scrollTop};
  function update(){
   grid.replaceChildren();
   const q=iconSearch.trim().toLocaleLowerCase();
   for(const path of paths){
    const name=dungeon?assetName(path):path.split('/').pop().replace(/\.svg$/i,'');
    if(!(q&&searchScope==='all')&&category(path)!==iconFolder)continue;
    if(q&&!(name+' '+label(category(path))+' '+path.split('/').pop()).toLocaleLowerCase().includes(q))continue;
    const b=button('',()=>onPick(path),grid);
    b.className='icon-tile';b.classList.toggle('active',current===path);b.title=dungeon?name:path;
    const img=node('img',b);img.loading='lazy';img.alt='';img.src=assetPreview(path);
    node('span',b,'',name);
    if(q&&searchScope==='all')node('small',b,'',label(category(path)));
   }
   if(!grid.childElementCount)node('p',grid,'muted','Иконки не найдены');
   grid.scrollTop=iconScroll;
  }
  search.oninput=()=>{iconSearch=search.value;iconScroll=0;update()};update();
 }
 draw();
}
function dungeonIconProperties(o,p,edit){
 const angle=field('Поворот, °','number',o.rotation||0,v=>{
  const degrees=((Math.round(Number(v)||0)%360)+360)%360;
  angle.value=degrees;edit('rotation',degrees);
 },p);
 angle.min='-360';angle.max='360';
 const picker=node('details',p,'font-picker icon-replacement');
 node('summary',picker,'','Заменить значок');
 const body=node('div',picker);
 picker.ontoggle=()=>{
  if(picker.open&&!body.childElementCount)iconBrowser(body,o.path,path=>{o.isTrap=trap(o);edit('path',path);tools()});
 };
}
function copySelection(items){
 const copies=duplicateObjects([...new Set(items.flatMap(members))]);
 const step=gridSettings().step;
 let left=Infinity,right=-Infinity;
 for(const o of copies){
  const angle=(o.rotation||0)*Math.PI/180;
  const radius=o.size*(Math.abs(Math.cos(angle))+Math.abs(Math.sin(angle)))/2;
  left=Math.min(left,o.x-radius);right=Math.max(right,o.x+radius);
 }
 const span=Math.ceil((right-left)/step)*step;
 const dx=right+span<=W?span:left>=span?-span:left+right<W?step:-step;
 for(const copy of copies)copy.x+=dx;
 target().push(...copies);multi=new Set(copies.map(o=>o.id));selected=copies[0].id;
 save();redraw();
}

function richToolbar(i,wrap){const bar=node('div',wrap,'rich-toolbar');for(const [label,mark,title] of [['Ж','**','Жирный'],['К','*','Курсив'],['Ч','__','Подчёркнутый']]){const b=button(label,()=>{const a=i.selectionStart,z=i.selectionEnd,part=i.value.slice(a,z);i.setRangeText(mark+part+mark,a,z,'end');i.focus();i.setSelectionRange(a+mark.length,z+mark.length);preview()},bar);b.title=title;b.setAttribute('aria-label',title)}const prev=node('div',wrap,'rich-preview');function preview(){prev.replaceChildren();formatRich(prev,i.value)}i.addEventListener('input',preview);preview()}
// Render a small safe markup language; never insert raw user HTML.
function safeLink(parent,label,raw){try{const u=new URL(raw);if(!['http:','https:'].includes(u.protocol))return false;const a=node('a',parent,'rich-link',label);a.href=u.href;a.target='_blank';a.rel='noopener noreferrer';return true}catch{return false}}
function formatRich(parent,value){const text=String(value??'');const tokens=/\[([^\]\n]+)\]\((https?:\/\/[^\s<>]+?)\)|https?:\/\/[^\s<>"']+|\*\*([^*]+)\*\*|__([^_]+)__|\*([^*]+)\*/gi;let last=0;for(const m of text.matchAll(tokens)){parent.append(document.createTextNode(text.slice(last,m.index)));if(m[1]!==undefined){if(!safeLink(parent,m[1],m[2]))parent.append(document.createTextNode(m[0]))}else if(/^https?:\/\//i.test(m[0])){let raw=m[0],tail='';while(/[.,;:!?\]»”]$/.test(raw)||raw.endsWith(')')&&raw.split(')').length>raw.split('(').length){tail=raw.slice(-1)+tail;raw=raw.slice(0,-1)}if(!safeLink(parent,raw,raw))parent.append(document.createTextNode(raw));if(tail)parent.append(document.createTextNode(tail))}else{const tag=m[3]!==undefined?'strong':m[4]!==undefined?'u':'em';formatRich(node(tag,parent),m[3]??m[4]??m[5])}last=m.index+m[0].length}parent.append(document.createTextNode(text.slice(last)))}
function dialogButtons(cancel='Отмена',submit='Сохранить'){
 $('cancel').hidden=cancel===null;
 $('cancel').textContent=cancel;
 $('form').querySelector('button[type=submit]').textContent=submit;
}


function ask(title,fields){return new Promise(resolve=>{const d=$('dialog'),f=$('form');dialogButtons();$('title').textContent=title;d.classList.remove('faction-dialog');d.classList.toggle('wide',fields.some(f=>f[2]==='rich'));$('fields').replaceChildren();for(const [key,label,type,value] of fields){const l=document.createElement('label');l.textContent=label;const i=document.createElement(['textarea','rich'].includes(type)?'textarea':'input');if(!['textarea','rich'].includes(type))i.type=type;i.name=key;i.value=value??'';if(currentDungeon&&['textarea','rich'].includes(type))limitText(i,key==='description'?20000:key==='text'&&fields.some(f=>f[0]==='number')?50000:100000);i.required=key==='name';if(type==='number'){i.min=0;i.step='any'}l.append(i);if(type==='rich') {i.className='rich-input';richToolbar(i,l)}$('fields').append(l)}f.onsubmit=e=>{e.preventDefault();const v=Object.fromEntries(new FormData(f));d.close();resolve(v)};$('cancel').onclick=()=>{d.close();resolve(null)};d.oncancel=()=>resolve(null);d.showModal()})}
const terrainFields=[['name','Название','text'],['description','Описание','textarea'],['guide','Сложность проводника','number'],['forage','Сложность фуражировки','number'],['full','Полное время (ч)','number'],['half','Половина времени (ч)','number']];
const encounterKinds=[['random','Случайная встреча','Случайные встречи',8],['special','Особая встреча','Особые встречи',6],['weather','Погода','Погода',6]];
const tableSize=k=>encounterKinds.find(x=>x[0]===k)[3];
const defaultRegion='valley';
function encounterTable(k,n=tableSize(k)){return Array.from({length:n},(_,i)=>state.encounterTables?.[k]?.[i]??'')}
function regionTables(k){return state.regionTables?.[k]?.length?state.regionTables[k]:[{id:defaultRegion,name:'Долина',rows:encounterTable(k)}]}
function region(k,choice){const rows=regionTables(k);return rows.find(t=>t.id===choice)||rows[0]}
function rules(){return {1:state.encounterRules?.[1]??'double',8:state.encounterRules?.[8]??'special'}}
function editEncounter(k,title,n){if(k!=='random'){editRegionTables(k,title);return}const d=$('dialog'),f=$('form'),fields=$('fields');dialogButtons();$('title').textContent=title;d.classList.remove('faction-dialog');d.classList.add('wide');fields.replaceChildren();const inputs=[],actions={};for(const [i,text] of encounterTable(k,n).entries()){const l=node('label',fields,'',String(i+1));const input=node('textarea',l,'rich-input');input.value=text;richToolbar(input,l);inputs.push(input);if(i===0||i===7){const value=i+1;const a=select('Особое условие',[['normal','Обычный результат'],...(i===0?[['double','Два дополнительных броска (без 1)']]:[['special','Бросок особой встречи']])],()=>{},fields);a.value=rules()[value];actions[value]=a}}f.onsubmit=e=>{e.preventDefault();state.encounterTables??={};state.encounterTables.random=inputs.map(i=>i.value);state.encounterRules=Object.fromEntries(Object.entries(actions).map(([v,i])=>[v,i.value]));d.close();save();tools()};$('cancel').onclick=()=>d.close();d.oncancel=null;d.showModal()}
function editRegionTables(k,title){const d=$('dialog'),f=$('form'),fields=$('fields');dialogButtons();$('title').textContent=title;d.classList.remove('faction-dialog');d.classList.add('wide');let tabs=clone(regionTables(k)),active=tabs[0].id,inputs=[];function collect(){const t=tabs.find(x=>x.id===active);if(inputs.length)t.rows=inputs.map(i=>i.value)}function commit(){collect();state.regionTables??={};state.regionTables[k]=clone(tabs);save();tools()}function draw(){fields.replaceChildren();inputs=[];const bar=node('div',fields,'region-tabs');for(const t of tabs){const b=button(t.name,()=>{collect();active=t.id;draw()},bar);b.classList.toggle('active',t.id===active);b.setAttribute('aria-pressed',String(t.id===active))}const plus=button('+',()=>{creator.hidden=!creator.hidden;if(!creator.hidden)name.focus()},bar);plus.title='Добавить вкладку';plus.setAttribute('aria-label','Добавить вкладку');const creator=node('div',fields,'region-create');creator.hidden=true;const name=field('Название региона','text','',()=>{},creator);button('Создать',()=>{const v=name.value.trim();if(!v||tabs.some(t=>t.name.toLocaleLowerCase()===v.toLocaleLowerCase())){name.setCustomValidity('Введите уникальное название региона');name.reportValidity();return}collect();const t={id:id(),name:v,rows:Array(tableSize(k)).fill('')};tabs.push(t);active=t.id;inputs=[];commit();draw()},creator);name.oninput=()=>name.setCustomValidity('');const t=tabs.find(x=>x.id===active);for(let i=0;i<tableSize(k);i++){const l=node('label',fields,'',String(i+1));const input=node('textarea',l,'rich-input');input.value=t.rows[i]||'';richToolbar(input,l);inputs.push(input)}}draw();f.onsubmit=e=>{e.preventDefault();commit();d.close();tools()};$('cancel').onclick=()=>d.close();d.oncancel=null;d.showModal()}
function rollDie(n){let x;do{x=crypto.getRandomValues(new Uint8Array(1))[0]}while(x>=256-256%n);return x%n+1}
function tableRoll(k,choice,roll=rollDie){const value=roll(tableSize(k));const t=k==='random'?null:region(k,choice);return {kind:k,value,text:t?t.rows[value-1]||'':encounterTable(k)[value-1],...(t?{regionId:t.id,regionName:t.name}:{})}}
function randomEncounter(choice,roll=rollDie,rule=rules()){const first=tableRoll('random',null,roll);function resolve(r){if(r.value===8&&rule[8]==='special')return {...r,special:tableRoll('special',choice,roll)};return r}if(first.value!==1||rule[1]!=='double')return resolve(first);const extra=[];for(let i=0;i<2;i++){let r,rerolls=0;do{r=tableRoll('random',null,roll);if(r.value===1)rerolls++}while(r.value===1);extra.push({...resolve(r),rerolls})}return {...first,extra}}
function regionSelect(k,d,p,label){const s=select(label,regionTables(k).map(t=>[t.id,t.name]),v=>{d.regions??={};d.regions[k]=v;save();tools()},p);s.value=region(k,d.regions?.[k]).id;return s}
function resultView(r,p){if(!r)return;const card=node('div',p,'roll-result');const label=encounterKinds.find(x=>x[0]===r.kind)?.[1]||'Бросок';node('strong',card,'',`${label}: ${r.value}${r.regionName?' · '+r.regionName:''}${r.rerolls?' (перебросов 1: '+r.rerolls+')':''}`);if(r.extra)node('p',card,'muted','Два дополнительных броска без результата 1');if(r.special)node('p',card,'muted','Переход к особой встрече');if(r.text||!r.extra&&!r.special)formatRich(node('div',card,'rich-output'),r.text||'Описание не заполнено');if(r.extra)for(const e of r.extra)resultView(e,card);if(r.special)resultView(r.special,card)}
function encounterControls(d,parent){for(const k of ['random','special']){const row=node('div',parent,'encounter-row');const b=button(encounterKinds.find(x=>x[0]===k)[1]+' · d'+tableSize(k),()=>{d.encounters??={};d.encounters[k]=k==='random'?randomEncounter(d.regions?.special):tableRoll(k,d.regions?.[k]);save();tools()},row);const r=d.encounters?.[k];if(r)resultView({...r,kind:k},row)}button('Очистить встречи',()=>{delete d.encounters;save();tools()},parent)}
function weatherControls(d,p){const row=node('div',p,'encounter-row');button('Бросок погоды',()=>{const r={...tableRoll('weather',d.regions?.weather),id:id(),at:new Date().toISOString()};(d.weatherRolls??=[]).push(r);save();tools()},row);const last=d.weatherRolls?.at(-1);if(last)resultView(last,p);showWeatherLog(d,p)}
function showWeatherLog(d,p){const log=d.weatherRolls||[];const details=node('details',p,'day-log');details.open=d===history;node('summary',details,'',`Ручные броски погоды (${log.length})`);for(const r of log)resultView(r,details)}
function newDay(d,roll=rollDie){ensureDayLog(d);const entry={id:id(),at:new Date().toISOString(),noise:d.noise??0,weather:tableRoll('weather',d.regions?.weather,roll)};for(const k of ['day','night']){const value=roll(6);d[k]=value;entry[k]={value,encounter:null}}for(const k of ['day','night'])if(entry[k].value<=entry.noise)entry[k].encounter=randomEncounter(d.regions?.special,roll);(d.newDays??=[]).push(entry);return entry}
function dayResult(entry,p,n){const card=node('article',p,'new-day-card');node('strong',card,'',`День ${n} · шум ${entry.noise}`);resultView(entry.weather,card);for(const [k,l] of [['day','День'],['night','Ночь']]){const r=entry[k];node('strong',card,'',`${l}: ${r.value} · ${r.encounter?'Встреча':'Без встречи'}`);if(r.encounter)resultView(r.encounter,card)}}
function showNewDays(d,p,archived=false){
 const days=d.newDays||[];
 if(!days.length)return;
 if(!archived)dayResult(days.at(-1),p,days.length);
 const count=archived?days.length:days.length-1;
 if(!count)return;
 const details=node('details',p,'day-log');
 details.open=archived;
 node('summary',details,'',`${archived?'Все дни':'Предыдущие дни'} (${count})`);
 for(let i=0;i<count;i++)dayResult(days[i],details,i+1);
}
function archivedExpedition(d){const out=clone(d);ensureDayLog(out);for(const k of ['noise','day','night','chase','encounters','regions'])delete out[k];return out}
function historyDialog(){const d=$('dialog'),f=$('form'),fields=$('fields');dialogButtons(null,'Закрыть');$('title').textContent='История экспедиций';d.classList.remove('faction-dialog');d.classList.add('wide');function draw(){fields.replaceChildren();if(!state.history.length)node('p',fields,'muted','Нет сохранённых экспедиций');for(const h of [...state.history].reverse()){const row=node('div',fields,'history-row');const open=button('',()=>{history=h;panelCollapsed=false;d.close();clearSelection();redraw()},row);open.className='history-open';node('strong',open,'',h.meta?.name||'Без названия');node('small',open,'',`Игровая: ${h.meta?.gameDate||'—'} · Реальная: ${h.meta?.realDate||'—'}`);const remove=button('×',()=>{if(!confirm('Удалить экспедицию «'+(h.meta?.name||'Без названия')+'»? Это действие нельзя отменить.'))return;state.history=state.history.filter(x=>x!==h);undoStack=[];redoStack=[];save(false);draw()},row);remove.className='danger history-delete';remove.title='Удалить экспедицию';remove.setAttribute('aria-label','Удалить '+(h.meta?.name||'экспедицию'))}}draw();f.onsubmit=e=>{e.preventDefault();d.close()};$('cancel').onclick=()=>d.close();d.oncancel=null;d.showModal()}
function finishExpedition(){const d=state.draft;if(!d||!confirm('Завершить экспедицию? Маршрут останется в истории, иконки и подписи — на карте.'))return;state.history.push(archivedExpedition(d));state.objects.push(...d.objects.filter(o=>!['stroke','arrow'].includes(o.kind)&&!o.party));state.draft=null;clearSelection();undoStack=[];redoStack=[];save(false);render();tools()}
const factionHP=[0,1,2,4,6,9,12,16,20];
const factionStats=[['force','Сила'],['cunning','Хитрость'],['wealth','Богатство']];
const factionMagic=['Нет','Низкая','Средняя','Высокая'];
const factionValue=v=>Math.max(1,Math.min(8,Math.round(Number(v)||1)));
function factionTotals(f){const [a,b,c]=factionStats.map(([k])=>factionValue(f[k]));return {hp:factionHP[a]+factionHP[b]+factionHP[c],income:c/2+(a+b)/4}}
function d8(){return (crypto.getRandomValues(new Uint8Array(1))[0]&7)+1}
function factionInitiative(factions,roll=d8){const rows=factions.map(f=>({id:f.id,name:f.name,rolls:[roll()]}));function resolve(group){if(group.length<2)return group;const buckets=new Map();for(const row of group){const n=row.rolls.at(-1);if(!buckets.has(n))buckets.set(n,[]);buckets.get(n).push(row)}return [...buckets.entries()].sort((a,b)=>b[0]-a[0]).flatMap(([,a])=>{if(a.length>1){for(const r of a)r.rolls.push(roll());return resolve(a)}return a})}return resolve(rows)}
const factionInfo=[['name','Название','text'],['description','Описание','rich'],['base','Главная база','text'],['tags','Теги','text'],['goal','Главная цель','textarea']];
const factionRows={influence:{title:'Точки влияния',add:'Добавить точку',fields:[['name','Что за точка?','text'],['location','Где находится?','text'],['maxHP','Макс. HP','number'],['currentHP','Текущие HP','number']]},assets:{title:'Активы',add:'Добавить актив',fields:[['name','Название','text'],['type','Тип','text'],['currentHP','Текущие HP','number'],['maxHP','Макс. HP','number'],['attack','Атака / Контратака','text'],['features','Особенности','textarea']]}};
function recordHP(r){const value=v=>v===''||v==null?0:Math.max(0,Number(v)||0);return {maxHP:value(r.maxHP??r.hp),currentHP:value(r.currentHP??r.hp??r.maxHP)}}
function treasureNumber(v){const raw=String(v).trim();if(!/^\d+(?:[.,]\d+)?$/.test(raw))return NaN;const n=Number(raw.replace(',','.'));return Number.isFinite(n)?n:NaN}
function treasureInput(parent,value){const l=node('label',parent,'faction-field');node('span',l,'field-label','Сокровища');const i=node('input',l);i.type='text';i.inputMode='decimal';i.required=true;i.value=String(value??0).replace('.',',');const validate=()=>{i.setCustomValidity(Number.isFinite(treasureNumber(i.value))?'':'Введите неотрицательное число, например 12,5');return i.checkValidity()};i.addEventListener('input',validate);validate();return i}
let placement=null;
function factionRecord(link){
 if(!link||!Object.hasOwn(factionRows,link.key))return;
 const faction=state.factions?.find(f=>f.id===link.fid);
 const record=faction?.[link.key]?.find(r=>r.id===link.rid);
 if(record)return {faction,record};
}
function factionMarker(link){
 return state.objects.find(o=>o.link?.fid===link.fid&&o.link.key===link.key&&o.link.rid===link.rid);
}
function syncFactionMarkers(fid){
 state.objects=state.objects.filter(o=>{
  if(o.link?.fid!==fid)return true;
  const r=factionRecord(o.link)?.record;
  if(!r?.iconPath)return false;
  o.path=r.iconPath;o.color=r.iconColor||'';
  return true;
 });
}
function focusFactionMarker(marker){
 showRequiredLayer('faction');clearSelection();tool='select';selected=marker.id;
 fitBoard=false;zoom=Math.max(zoom,1);tx=svg.clientWidth/2-marker.x*zoom;ty=svg.clientHeight/2-marker.y*zoom;
 transform();redraw();
}
function beginPlacement(link){
 const marker=factionMarker(link);
 if(marker){focusFactionMarker(marker);return}
 placement=link;activateTool('place');panel.scrollTop=0;
}
function placeRecord([x,y]){
 const record=factionRecord(placement)?.record;
 if(!record?.iconPath||factionMarker(placement)){activateTool('select');return}
 const marker={id:id(),kind:'icon',scope:'faction',link:placement,x,y,path:record.iconPath,color:record.iconColor||'',size:iconSize};
 state.objects.push(marker);showRequiredLayer('faction');selected=marker.id;tool='select';save();redraw();
}
document.addEventListener('keydown',e=>{if(e.key==='Escape'&&tool==='place')activateTool('select')});
function recordPicker(row,value,entry,link,onPlace){
 const box=node('div',row,'record-picker'),bar=node('div',box,'record-actions');
 const preview=node('img',bar);preview.alt='';
 const picker=node('div',box,'record-library');picker.hidden=true;
 const choose=button('Выбрать иконку',()=>{
  picker.hidden=!picker.hidden;
  if(!picker.hidden){picker.replaceChildren();iconBrowser(picker,entry.iconPath,path=>{entry.iconPath=path;picker.hidden=true;update()})}
 },bar);
 entry.iconPath=value.iconPath||'';entry.iconColor=value.iconColor||'';
 const colors=node('div',box,'record-actions');
 function drawColor(){
  colors.replaceChildren();colorField('Цвет иконки',entry.iconColor,v=>entry.iconColor=v,colors);
  button('Исходный цвет',()=>{entry.iconColor='';drawColor()},colors);
 }
 const placed=!!factionMarker(link);
 const place=button(placed?'Сохранить и найти на карте':'Сохранить и разместить на карте',()=>onPlace(link),bar);
 function update(){
  preview.hidden=colors.hidden=place.hidden=!entry.iconPath;
  if(entry.iconPath){preview.src=url(entry.iconPath);preview.title=entry.iconPath;choose.textContent='Сменить иконку'}
 }
 drawColor();update();
}
function recordMapActions(card,f,key,r,treasure){
 if(!r.iconPath)return;
 const link={fid:f.id,key,rid:r.id},marker=factionMarker(link);
 const bar=node('div',card,'record-actions'),img=node('img',bar);img.src=url(r.iconPath);img.alt='';
 function leave(){
  if(!treasure.reportValidity())return false;
  if(treasureNumber(treasure.value)!==Number(f.treasure??0)&&!confirm('Закрыть без сохранения изменений сокровищ?'))return false;
  $('dialog').close();return true;
 }
 button(marker?'Найти на карте':'Разместить на карте',()=>{if(leave())beginPlacement(link)},bar);
 if(marker)button('Убрать с карты',()=>{
  state.objects=state.objects.filter(o=>o!==marker);save();redraw();bar.remove();recordMapActions(card,f,key,r,treasure);
 },bar);
}
function recordTip(link,data,tip){
 const {faction,record}=data,h=recordHP(record);
 node('div',tip,'',faction.name+' · '+(link.key==='assets'?'Актив':'Точка влияния'));
 node('div',tip,'',h.currentHP+' / '+h.maxHP+' HP');
 for(const [key,label] of factionRows[link.key].fields){
  if(['name','maxHP','currentHP'].includes(key)||!record[key])continue;
  node('strong',tip,'field-label',label);formatRich(node('div',tip,'rich-output'),record[key]);
 }
}
function factionView(fid){if(failed||history||gesture)return;const f=state.factions?.find(x=>x.id===fid);if(!f)return;const d=$('dialog'),form=$('form'),fields=$('fields');dialogButtons('Закрыть','Сохранить сокровища');$('title').textContent=f.name;d.classList.add('wide','faction-dialog');fields.replaceChildren();const head=node('div',fields,'faction-view-head');node('span',head,'muted','Лист фракции · просмотр');const edit=button('Редактировать',()=>{if(!treasure.reportValidity())return;const draft=treasureNumber(treasure.value);d.close();factionSheet(f,draft)},head);edit.classList.add('primary');
 const info=node('div',fields,'faction-view-info');for(const [k,l,t] of factionInfo.filter(([k])=>k!=='name')){const part=node('div',info,'faction-view-field');node('strong',part,'field-label',l);const value=node('div',part,'rich-output');formatRich(value,f[k]||'—')}
 const stats=node('div',fields,'faction-stats faction-view-stats');const totals=factionTotals(f);for(const [k,l,v] of [...factionStats.map(([k,l])=>[k,l,factionValue(f[k])]),['hp','HP',totals.hp],['magic','Магия',f.magic||'Нет']]){const cell=node('div',stats,'faction-calculated');node('span',cell,'field-label',l);node('output',cell,'',v)}const treasure=treasureInput(stats,f.treasure);node('span',treasure.parentElement,'faction-income','(прибыль: '+totals.income.toLocaleString('ru-RU')+')');
 for(const [key,config] of Object.entries(factionRows)){const section=node('section',fields,'faction-records');node('h3',section,'',config.title);const rows=node('div',section,'faction-rows');if(!f[key]?.length)node('p',rows,'muted','Нет записей');for(const r of f[key]||[]){const h=recordHP(r);const card=node('article',rows,'faction-view-record');const top=node('div',card,'faction-record-head');node('strong',top,'',r.name||'Без названия');node('span',top,'faction-hp-chip',`${h.currentHP} / ${h.maxHP} HP`);const meter=node('progress',card,'faction-hp-meter');meter.max=Math.max(1,h.maxHP);meter.value=Math.min(h.currentHP,meter.max);meter.setAttribute('aria-label','Текущие HP из максимальных HP');for(const [k,l] of config.fields.filter(([k])=>!['name','maxHP','currentHP'].includes(k))){const field=node('div',card,'faction-view-field');node('strong',field,'field-label',l);formatRich(node('div',field,'rich-output'),r[k]||'—')}recordMapActions(card,f,key,r,treasure)}}
 form.onsubmit=e=>{e.preventDefault();const n=treasureNumber(treasure.value);if(!Number.isFinite(n))return;const current=state.factions?.find(x=>x.id===fid);if(!current)return;current.treasure=n;treasure.value=String(n).replace('.',',');save();tools()};$('cancel').onclick=()=>d.close();d.oncancel=null;d.showModal()}
function factionSheet(existing,treasureDraft){if(failed||history||gesture)return;const d=$('dialog'),form=$('form'),fields=$('fields');dialogButtons();const f=existing?clone(existing):{id:id(),name:'',description:'',base:'',tags:'',goal:'',force:1,cunning:1,wealth:1,magic:'Нет',treasure:0,influence:[],assets:[]};if(treasureDraft!==undefined)f.treasure=treasureDraft;$('title').textContent=existing?'Редактирование фракции':'Создать фракцию';d.classList.add('wide','faction-dialog');fields.replaceChildren();const controls={};
 function control(parent,key,label,type,value){const l=node('label',parent,'faction-field');node('span',l,'field-label',label);const i=node(type==='textarea'||type==='rich'?'textarea':'input',l);if(type!=='textarea'&&type!=='rich')i.type=type;i.value=value??'';if(type==='number'){i.min=0;i.step='any'}if(type==='rich'){i.className='rich-input';richToolbar(i,l)}return i}
 for(const [k,l,t] of factionInfo)controls[k]=control(fields,k,l,t,f[k]);controls.name.required=true;
 const stats=node('div',fields,'faction-stats');for(const [k,l] of factionStats){const i=control(stats,k,l,'number',f[k]);i.min=1;i.max=8;i.step=1;i.required=true;controls[k]=i}
 const hp=node('div',stats,'faction-calculated');node('span',hp,'field-label','HP');const hpOut=node('output',hp,'');const magicLabel=node('label',stats,'faction-field');node('span',magicLabel,'field-label','Магия');controls.magic=node('select',magicLabel);for(const v of factionMagic){const option=node('option',controls.magic,'',v);option.value=v}controls.magic.value=f.magic||'Нет';controls.treasure=treasureInput(stats,f.treasure);const income=node('span',controls.treasure.parentElement,'faction-income');function calculate(){const t=factionTotals(Object.fromEntries(factionStats.map(([k])=>[k,controls[k].value])));hpOut.textContent=t.hp;income.textContent='(прибыль: '+t.income.toLocaleString('ru-RU')+')'}for(const [k] of factionStats)controls[k].oninput=calculate;calculate();
 let requestedLink;
 function saveAndPlace(link){
  requestedLink=link;
  try{form.requestSubmit()}finally{requestedLink=null}
 }
 const rowControls={};for(const [key,config] of Object.entries(factionRows)){const section=node('section',fields,'faction-records');node('h3',section,'',config.title);const rows=node('div',section,'faction-rows');const entries=rowControls[key]=[];function addRow(value={}){const row=node('div',rows,'faction-record');const entry={id:value.id||id(),controls:{}};entries.push(entry);const hp=recordHP(value);for(const [k,l,t] of config.fields){const i=entry.controls[k]=control(row,k,l,t,hp[k]??value[k]);if(t==='number'){i.step=1;i.required=true}}const max=entry.controls.maxHP,cur=entry.controls.currentHP;function validate(){cur.max=max.value;cur.setCustomValidity(Number(cur.value)>Number(max.value)?'Текущие HP не могут превышать максимальные':'')}max.oninput=cur.oninput=validate;validate();recordPicker(row,value,entry,{fid:f.id,key,rid:entry.id},saveAndPlace);button('Удалить строку',()=>{entries.splice(entries.indexOf(entry),1);row.remove()},row).classList.add('danger')};for(const value of f[key]||[])addRow(value);button(config.add,()=>addRow(),section)}
 function close(){d.classList.remove('faction-dialog');d.close()}function back(){close();if(existing)factionView(f.id)}if(existing)button('Удалить фракцию',()=>{if(!confirm('Полностью удалить фракцию «'+existing.name+'»?'))return;state.factions=state.factions.filter(x=>x.id!==existing.id);if(state.factionInitiative)state.factionInitiative=state.factionInitiative.filter(x=>x.id!==existing.id);syncFactionMarkers(existing.id);close();save();redraw()},fields).classList.add('danger');
 form.onsubmit=e=>{e.preventDefault();for(const [k,i] of Object.entries(controls))f[k]=k==='treasure'?treasureNumber(i.value):i.type==='number'?Number(i.value):i.value;if(!Number.isFinite(f.treasure))return;if(!f.name.trim()){controls.name.setCustomValidity('Введите название');controls.name.reportValidity();controls.name.oninput=()=>controls.name.setCustomValidity('');return}for(const [k,entries] of Object.entries(rowControls))f[k]=entries.map(r=>({id:r.id,...(r.iconPath?{iconPath:r.iconPath,iconColor:r.iconColor}:{}),...Object.fromEntries(Object.entries(r.controls).map(([k,i])=>[k,i.type==='number'?Number(i.value):i.value]))}));state.factions??=[];const index=state.factions.findIndex(x=>x.id===f.id);if(index>=0)state.factions[index]=f;else state.factions.push(f);factionChoice=f.id;syncFactionMarkers(f.id);close();save();redraw();if(requestedLink)beginPlacement(requestedLink);else factionView(f.id)};$('cancel').onclick=back;d.oncancel=e=>{e.preventDefault();back()};d.showModal()}
function tools(){
 if(!state||!assets)return;
 const scroll=panel.scrollTop,right=$('inspector'),top=right.scrollTop,previous=lastContext;
 right.replaceChildren();
 $('context').replaceChildren();$('actions').replaceChildren();
 buildTools();buildInspector();syncFloating();syncPanel();syncBackground();drawFloor();
 panel.scrollTop=scroll;right.scrollTop=previous===lastContext?top:0;updateHistoryButtons();
}
function showRecovery({link,message}){
  const box=sectionBox('Сверка изменений');
  node('p',box,'muted',message);
  link.textContent='Скачать локальную копию';box.append(link);
  const remote=node('a',box,'','Открыть серверную версию в новой вкладке');
  remote.href=location.pathname+'?dungeon='+encodeURIComponent(dungeonId);remote.target='_blank';remote.rel='noopener';
}
function buildTools(){
 panel.replaceChildren();if(dungeonRecovery){showRecovery(dungeonRecovery);return}if(failed&&!history&&mode!=='view'){const p=sectionBox('Сохранение остановлено');node('p',p,'muted','Обновите страницу после сохранения резервной копии. Редактирование временно отключено.');return}if(history){const p=sectionBox('История экспедиции');button('Закрыть историю',()=>{history=null;render();tools()},p);for(const [k,l] of [['name','Название'],['members','Участники'],['gameDate','Игровая дата'],['realDate','Реальная дата']]){node('strong',p,'field-label',l);node('div',p,'meta-value',history.meta[k]||'—')}showNewDays(history,p,true);showDayLog(history,p);showWeatherLog(history,p);return}if(mode==='view')return;
 if(mode==='dungeon'){if(!dungeonControls())return;if(!playing()){roomContents();templateTools();constructionTools()}}
 if(mode==='exp'){
  const reminders=sectionBox('Правила и погоня');for(const [k,l] of reminderKinds)button(l,()=>openFloating(k,l),reminders);
  button('История экспедиций',historyDialog,$('actions'));
  if(!state.draft){button('Создать экспедицию',createExpedition,sectionBox('Экспедиция')).className='primary';return}
  const d=state.draft;
  expeditionPanel(d);
  const encounters=sectionBox('Ручные броски');const dice=node('div',encounters,'dice-grid');for(const [k,l] of [['day','День'],['night','Ночь']])button(`${l}: ${d[k]??'—'} · d6`,()=>{recordDayRoll(d,k);save();tools()},dice);button('Очистить броски',()=>{ensureDayLog(d);d.day=d.night=null;save();tools()},encounters);showDayLog(d,encounters);encounterControls(d,encounters);
  weatherControls(d,sectionBox('Погода'));
 }
 if(mode==='faction'&&tool==='place'){
  const r=factionRecord(placement)?.record;
  const p=sectionBox(r?.name||'Размещение иконки');
  node('p',p,'muted',r?.iconPath?'Нажмите на карту, чтобы поставить иконку.':'Запись больше недоступна.');
  button('Отменить размещение (Esc)',()=>activateTool('select'),p);return;
 }
 if(mode==='faction'){factionControls()}
 const t=sectionBox(mode==='exp'?'Маршрут':'Инструменты');
 if(mode==='exp')panel.prepend(t.parentElement);
 const grid=node('div',t,'tool-grid');
 const options=[['select','Выбор / перемещение']];
 if(mode!=='faction')options.push(['brush','Кисть']);
 if(mode==='exp'||playing())options.push(['arrow','Стрелка']);
 if(!playing())options.push(['text','Текст']);
 options.push(['icon','Иконка']);
 if(playing())options.push(['noteIcon','Иконка с заметкой']);
 for(const [k,l] of options){
  const b=button(l,()=>activateTool(k),grid);
  b.classList.toggle('active',tool===k);b.setAttribute('aria-pressed',String(tool===k));
 }
 if(playing())roomContents();
 const o=objects().find(o=>o.id===selected&&editable(o)&&visible(o));
 if(mode==='edit'&&!o&&tool==='select'){
  const info=sectionBox('Свойства','selection-help',$('inspector'));
  node('p',info,'hint','Выберите объект на карте, чтобы изменить его свойства.');
  node('p',info,'muted','Shift + клик — выделить несколько объектов. Alt + перетаскивание — создать копию текста или иконки.');
 }
 if(o){const p=sectionBox(o.kind==='icon'?'Выбранная иконка':o.kind==='text'?'Выбранный текст':o.kind==='hex'?(currentDungeon?'Область комнаты':'Выбранный гекс'):'Выбранный маршрут','properties');const a=picked();const edit=(key,value)=>{o[key]=value;const r=factionRecord(o.link)?.record;if(r&&key==='color')r.iconColor=value;render();save()};if(a.length>1)node('p',p,'muted',`Выделено: ${a.length}. Свойства применяются к активному объекту.`);if(o.groupId&&members(o).some(x=>!visible(x)))node('p',p,'muted','Скрытые участники группы также перемещаются и удаляются вместе с ней.');
  if(currentDungeon&&['icon','text'].includes(o.kind)){
   select('Слой объекта',['architecture','furniture','monsters','numbers','notes'].map(k=>[k,boardLayers[k]]),k=>{
    if(checkLayer(k)){o.layer=k;save()}redraw();
   },p).value=boardLayer(o);
  }
  if(o.kind==='text'){button('Изменить текст',async()=>{const v=await ask('Текст',[['text','Текст','textarea',o.text]]);if(v){edit('text',v.text);tools()}},p);colorField('Цвет текста',o.color,v=>edit('color',v),p);field('Размер текста','number',o.size,v=>edit('size',Math.max(1,Number(v)||24)),p);fontPicker(o.font||'sans-serif',v=>edit('font',v),p)}
  if(o.kind==='icon'){
   const preview=node('div',p,'icon-preview');
   const img=node('img',preview);img.alt='Нет файла';img.src=url(o.path);
   node('span',preview,'',o.path.split('/').pop());
   if(currentDungeon){
    if(monster(o))button('Карточка монстра',()=>editCardIcon(o),p).disabled=!canChangeLayer('notes');
    else{
     select('Тип объекта',[['item','Предмет'],['trap','Ловушка']],v=>{edit('isTrap',v==='trap');tools()},p).value=trap(o)?'trap':'item';
     if(trap(o))trapPanel(p,o);
    }
    dungeonIconProperties(o,p,edit);
   }
   colorField('Цвет иконки',o.color,v=>edit('color',v),p);button('Вернуть исходный цвет',()=>{if(o.link)edit('color','');else{delete o.color;save()}redraw()},p);field('Размер иконки','number',o.size,v=>edit('size',Math.max(1,Number(v)||40)),p);node('p',p,'muted','Размер также меняется перетаскиванием края или угла.');}
  if(['stroke','arrow'].includes(o.kind)){colorField('Цвет линии',o.color,v=>edit('color',v),p);field('Толщина линии','number',o.size,v=>edit('size',Math.max(1,Number(v)||1)),p)}
  if(o.kind==='hex'){const hexes=a.filter(x=>x.kind==='hex');for(const k of ['w','h'])field(k==='w'?'Ширина':'Высота','number',o[k],v=>{for(const h of hexes)h[k]=Math.max(1,Number(v)||1);render();save()},p);const types=select('Тип выбранных областей',[['','Разные типы'],...mapTypes().map(t=>[t.id,t.name])],v=>{if(!v)return;for(const h of hexes)h.type=v;save();redraw()},p);types.value=hexes.every(h=>h.type===o.type)?o.type:'';}
  if(currentDungeon&&a.length&&a.every(x=>['text','icon'].includes(x.kind)))button('Копировать',()=>copySelection(a),p);
  if(a.length>1&&a.every(x=>!x.party&&['text','icon'].includes(x.kind)))button('Сгруппировать (Ctrl/⌘ G)',()=>groupAction(),p);if(a.some(x=>x.groupId))button('Разгруппировать',()=>groupAction(true),p);button('Удалить выбранное',deletePicked,p).classList.add('danger');
 }
 if(tool==='brush'&&mode!=='faction'){const p=sectionBox('Кисть');colorField('Цвет кисти',brushColor,v=>brushColor=v,p);field('Толщина кисти','number',size,v=>size=Math.max(1,Number(v)||1),p)}
 if(tool==='arrow'){const p=sectionBox('Стрелка');colorField('Цвет стрелки',arrowColor,v=>arrowColor=v,p);field('Толщина стрелки','number',arrowSize,v=>arrowSize=Math.max(1,Number(v)||1),p)}
 if(tool==='text'){const p=sectionBox('Новый текст');colorField('Цвет текста',textColor,v=>textColor=v,p);field('Размер текста','number',textSize,v=>textSize=Math.max(1,Number(v)||24),p);fontPicker(font,v=>font=v,p)}
 if(tool==='icon'||tool==='noteIcon'){
  const p=sectionBox(tool==='noteIcon'?'Иконка с заметкой':'Новая иконка','Новая иконка');
  if(playing())node('p',p,'muted',tool==='noteIcon'?'Выберите значок и нажмите на карту, чтобы добавить заметку.':'Выберите значок и нажмите на карту.');
  field('Размер иконки','number',iconSize,v=>iconSize=Math.max(1,Number(v)||40),p);colorField('Цвет иконки',iconColor,v=>iconColor=v,p);button('Использовать исходный цвет',()=>{iconColor='';tools()},p);iconBrowser(p);if(!iconColor)node('p',p,'muted','Используется исходный цвет изображения.');}
 if((editingTypes()||mode==='faction')&&o&&['icon','text'].includes(o.kind)&&(!currentDungeon||canChangeLayer('notes'))){
  const room=mode==='dungeon';
  const notes=sectionBox(room?'Заметки':'Справки объектов');button(descriptionIcon(o)?(room?'Изменить заметку':'Изменить описание'):(room?'Создать заметку':'Создать описание'),editDescription,notes);if(descriptionIcon(o))button(room?'Удалить заметку':'Удалить описание',()=>{const n=descriptionIcon(o);if(n&&confirm('Удалить описание объекта?')){delete n.note;save();redraw()}},notes);
 }
 if(editingTypes()&&(!currentDungeon||canChangeLayer('architecture'))){
  const room=mode==='dungeon',label=room?'комнаты':'местности',fields=room?terrainFields.slice(0,2):terrainFields;
  const p=sectionBox(room?'Области старых карт':'Местность');if(!mapTypes().some(t=>t.id===terrainChoice))terrainChoice='';select('Тип '+label,[['','Выберите тип'],...mapTypes().map(t=>[t.id,t.name])],v=>{terrainChoice=v},p).value=terrainChoice;
  const place=button(tool==='hex'?'Закончить размещение':'Разместить тип '+label,()=>{activateTool(tool==='hex'?'select':'hex')},p);place.classList.toggle('active',tool==='hex');node('p',p,'muted',tool==='hex'?'Кликайте по карте для размещения.':'Shift + клик в режиме выбора — выделить несколько областей.');
  button('Создать тип '+label,async()=>{const v=await ask('Тип '+label,fields);if(v){const type={...v,id:id()};const host=room?activeDungeon():state;(host.types??=[]).push(type);terrainChoice=type.id;save();tools()}},p);button('Изменить тип '+label,async()=>{const t=mapTypes().find(t=>t.id===terrainChoice);if(!t)return;let description;
 try{description=await fullDescription(t.description)}catch(e){status(e.message,'error');return}
 if(!mapTypes().includes(t)||$('dialog').open)return;
 const v=await ask('Тип '+label,fields.map(f=>[...f,f[0]==='description'?description:t[f[0]]]));if(v){Object.assign(t,v);save();redraw()}},p);
  if(!room){const enc=sectionBox('Таблицы');for(const [k,label,title,n] of encounterKinds)button(title,()=>editEncounter(k,title,n),enc)}
 }

}
function descriptionIcon(o,list=objects()){if(currentDungeon&&hiddenLayers.has('notes'))return null;if(!o||!['icon','text'].includes(o.kind))return null;if(o.kind==='icon'&&o.note)return o;if(o.groupId)return list.find(x=>x.kind==='icon'&&x.groupId===o.groupId&&x.note&&visible(x))||null;return null}
async function editDescription(){const a=picked();if(!a.length){alert('Вам нужно выделить объект для создания описания');return}const all=[...new Set(a.flatMap(members))];const active=all.find(o=>o.id===selected);const icon=(currentDungeon&&monster(active)?active:null)||descriptionIcon(active,all)||(active?.kind==='icon'?active:all.find(o=>o.kind==='icon'&&o.groupId===active?.groupId)||all.find(o=>o.kind==='icon'));if(!icon){alert('Выделите иконку или группу с иконкой');return}if(all.some(o=>o.id!==icon.id&&(!icon.groupId||o.groupId!==icon.groupId))){alert('Выделите одну иконку или одну группу');return}let description;
 try{description=await fullDescription(icon.note?.description)}catch(e){status(e.message,'error');return}
 if(!objects().includes(icon)||$('dialog').open)return;
 if(currentDungeon&&monster(icon))return editMonster(icon,description);
 const v=await ask('Описание объекта',[['name','Название','text',icon.note?.name],...(currentDungeon?[['summary','Краткое описание','textarea',icon.note?.summary]]:[]),['description','Описание','rich',description]]);if(v){icon.note={...icon.note,...v};save();redraw()}}
function closeMapTip(){$('tip').hidden=true}
function startMapTip(title){const tip=$('tip');tip.replaceChildren();const head=node('div',tip,'map-tip-heading');node('strong',head,'terrain-title',title);const close=button('×',closeMapTip,head);close.className='map-tip-close';close.title='Закрыть (Esc)';close.setAttribute('aria-label','Закрыть подсказку');return tip}
document.addEventListener('keydown',e=>{if(e.key==='Escape'&&!$('tip').hidden)closeMapTip()});
function positionTip(e){const tip=$('tip');tip.hidden=false;const r=svg.getBoundingClientRect();tip.style.left=Math.max(0,Math.min(e.clientX-r.left+12,r.width-tip.offsetWidth))+'px';tip.style.top=Math.max(0,Math.min(e.clientY-r.top+12,r.height-tip.offsetHeight))+'px'}
function mapTooltip(o,p,e){
 if(currentDungeon){if(dungeonCard(o,p,e))return;if(cardFocus)closeCard()}
 if(mode==='view'||mode==='exp'||history){
 const icon=descriptionIcon(o);
 const linked=o?.link?o:o?.groupId&&objects().find(x=>x.groupId===o.groupId&&x.link&&visible(x));
 const data=factionRecord(linked?.link);
 if(data||icon){
  const tip=startMapTip(data?(data.record.name||'Без названия'):icon.note.name);
  if(data)recordTip(linked.link,data,tip);
  if(icon){if(data)node('strong',tip,'field-label',icon.note.name);showDescription(node('div',tip,'rich-output object-description'),icon.note.description,e)}
  positionTip(e);return;
 }
}const h=o?.kind==='hex'?o:hexAt(p);if(h)tooltip(h,e)}
function hexAt([x,y]){return [...(mode==='dungeon'?activeDungeon()?.objects||[]:state.objects)].reverse().find(o=>{if(o.kind!=='hex'||!visible(o)||o.w<=0||o.h<=0)return false;const a=Math.abs(x-o.x)/(o.w/2),b=Math.abs(y-o.y)/(o.h/2);return b<=1&&a<=(mode==='dungeon'?1:1-b/2)})}
function tooltip(o,e){const t=mapTypes().find(t=>t.id===o.type);if(!t)return;const tip=startMapTip(t.name);if(t.description)showDescription(node('div',tip,'terrain-description'),t.description,e);if(mode!=='dungeon')for(const [label,val] of [['Сложность проводника',t.guide],['Сложность фуражировки',t.forage],['Полное время',`${t.full} ч`],['Половина времени',`${t.half} ч`]]){const r=node('div',tip,'terrain-row');node('strong',r,'',label);node('span',r,'',val)}positionTip(e)}

document.addEventListener('pointerdown',e=>{if(!e.target.closest('#tip'))$('tip').hidden=true});
svg.addEventListener('wheel',e=>{e.preventDefault();fitBoard=false;$('tip').hidden=true;if(e.altKey){const r=svg.getBoundingClientRect();zoomAt(Math.exp(-e.deltaY*.002),e.clientX-r.left,e.clientY-r.top);return}else if(e.metaKey||e.ctrlKey)tx-=e.deltaY||e.deltaX;else{ty-=e.deltaY;tx-=e.deltaX}transform()},{passive:false});
svg.onpointerdown=async e=>{if(gesture||!state||!assets||$('dialog').open||backgroundLoading||mode==='dungeon'&&!activeDungeon()||e.button!==0&&e.button!==1)return;$('tip').hidden=true;const p=point(e),o=objects().find(o=>o.id===e.target.closest('[data-id]')?.dataset.id),can=!failed&&!history&&(mode==='edit'||mode==='faction'||mode==='exp'&&state.draft||mode==='dungeon'&&activeDungeon()&&(dungeonMode==='edit'||['brush','arrow','icon','noteIcon'].includes(tool)));
 if(startGameMove(e,p,o))return;
 if(currentDungeon&&can&&e.button===0&&!e.shiftKey){
  if(tool==='area'||tool==='capture'){beginArea(e,p);return}
  if(tool==='stamp'){placeTemplate(p);return}
 }

 if(alignment&&can&&e.button===0&&!e.shiftKey){alignPoint(p);return}if(can&&currentDungeon&&e.button===0&&!e.shiftKey&&Object.hasOwn(buildLabels,tool)){beginBuild(e,p);return}
 if(can&&mode==='faction'&&tool==='place'&&e.button===0&&!e.shiftKey){placeRecord(p);return}if(e.button===0&&tool==='select'&&!e.shiftKey&&(!o||!editable(o))&&selected){clearSelection();redraw()}if(can&&tool==='select'&&o&&editable(o)&&e.altKey&&e.button===0&&['text','icon'].includes(o.kind)){e.preventDefault?.();const originals=members(o);gesture={kind:'duplicate',p,screen:[e.clientX,e.clientY],originals,clicked:o,items:[]};svg.setPointerCapture(e.pointerId);return}if(can&&tool==='select'&&o&&editable(o)&&e.target.dataset.resize){gesture={kind:'resize',o,old:clone(o),p};svg.setPointerCapture(e.pointerId);return}if(e.button===1||(e.shiftKey&&(!o||!editable(o)||tool!=='select'))||!can||tool==='select'&&!o){gesture={kind:'pan',x:e.clientX,y:e.clientY,tx,ty,o};svg.setPointerCapture(e.pointerId);return}if(tool==='select'&&o){if(!editable(o)){gesture={kind:'pan',x:e.clientX,y:e.clientY,tx,ty,o};svg.setPointerCapture(e.pointerId);return}if(e.shiftKey){if(o.kind==='hex'?picked().some(x=>x.kind!=='hex'):!['text','icon'].includes(o.kind)||picked().some(x=>!['text','icon'].includes(x.kind)))return;const m=members(o);const remove=m.filter(visible).every(x=>multi.has(x.id)||selected===x.id);if(selected)multi.add(selected);for(const x of m){if(remove)multi.delete(x.id);else multi.add(x.id)}selected=target().find(x=>multi.has(x.id)&&visible(x))?.id||null;redraw();return}if(currentDungeon)cardFocus=null;if(!multi.has(o.id)&&selected!==o.id){clearSelection();for(const x of members(o))multi.add(x.id)}selected=o.id;for(const x of members(o))multi.add(x.id);gesture={kind:'move',p,screen:[e.clientX,e.clientY],clicked:o,items:picked().flatMap(members).filter((x,i,a)=>a.indexOf(x)===i).map(x=>({o:x,old:clone(x)}))};svg.setPointerCapture(e.pointerId);render();tools();return}
 const path=currentDungeon?dungeonChoice:choice;
 const addingIcon=tool==='icon'||tool==='noteIcon';
 const layerName=addingIcon?placementLayer(path):boardLayer({kind:tool});
 if(currentDungeon&&tool!=='select'&&!checkLayer(layerName))return;
 if(tool==='noteIcon'&&!checkLayer('notes'))return;
 if(tool!=='select')showRequiredLayer(mode==='faction'?'faction':['brush','arrow'].includes(tool)?'stroke':tool);
 const pos=tool==='brush'?p:snapPosition(p);
 let n={id:id(),kind:tool,x:pos[0],y:pos[1]};
 if(mode==='faction')n.scope='faction';
 if(playing())n.gameMark=true;
 if(tool==='arrow'||tool==='brush'){
  const arrow=tool==='arrow';
  Object.assign(n,{kind:arrow?'arrow':'stroke',points:[p,p],color:arrow?arrowColor:brushColor,size:arrow?arrowSize:size});
  target().push(n);gesture={kind:arrow?'arrow':'draw',o:n};svg.setPointerCapture(e.pointerId);render();return;
 }
 if(tool==='text'){
  const v=await ask('Подпись',[['text','Текст','textarea']]);
  if(!v||!v.text)return;
  Object.assign(n,{text:v.text,color:textColor,size:textSize,font});
 }else if(addingIcon){
  if(!assets.icons.includes(path)&&!(currentDungeon&&assets.dungeons.includes(path))){
   status('Сначала выберите значок в библиотеке.','error');return;
  }
  if(currentDungeon){n.layer=layerName;n.isTrap=path.startsWith('dungeons/traps/')||path.startsWith('dungeons/library/Ловушки/')}
  Object.assign(n,{kind:'icon',path,size:iconSize,...(iconColor?{color:iconColor}:{})});
  if(tool==='noteIcon'){
   const note=await gameNote(n);
   if(!note||failed)return;
   n.note=note;
  }
 }else if(tool==='hex'&&editingTypes()){if(!mapTypes().some(t=>t.id===terrainChoice))return;Object.assign(n,{type:terrainChoice,w:currentDungeon?.grid?.snap?gridSettings().step:165,h:currentDungeon?.grid?.snap?gridSettings().step:140})}else return;target().push(n);clearSelection();if(tool!=='hex'){if(!playing())selected=n.id;tool='select'}render();tools();save()};
svg.onpointermove=e=>{if(!gesture){if(tool==='stamp')moveStamp(point(e));return}const g=gesture,p=point(e);
 if(g.kind==='area'){if(g.pointer===e.pointerId)moveArea(p);return}
 if(currentDungeon&&['move','pan'].includes(g.kind)&&!g.dragged){
  const [x,y]=g.screen||[g.x,g.y];
  if(Math.hypot(e.clientX-x,e.clientY-y)<5)return;
  g.dragged=true;
 }
 if(g.kind==='build'){if(e.pointerId===g.pointer)moveBuild(p);return}if(g.kind==='pan'){fitBoard=false;tx=g.tx+e.clientX-g.x;ty=g.ty+e.clientY-g.y;transform()}else if(g.kind==='arrow'){g.o.points[1]=p;render()}else if(g.kind==='draw'){g.o.points.push(p);render()}else if(g.kind==='resize'){const initial=Math.max(Math.abs(g.p[0]-g.old.x),Math.abs(g.p[1]-g.old.y),1);const now=Math.max(Math.abs(p[0]-g.old.x),Math.abs(p[1]-g.old.y));g.o.size=Math.max(1,Math.round(g.old.size*now/initial));render()}else{if(g.kind==='duplicate'&&!g.items.length){if(Math.hypot(e.clientX-g.screen[0],e.clientY-g.screen[1])<4)return;const copies=duplicateObjects(g.originals);target().push(...copies);clearSelection();for(const n of copies)multi.add(n.id);selected=copies[g.originals.indexOf(g.clicked)]?.id||copies[0].id;g.items=copies.map(o=>({o,old:clone(o)}));}let dx=p[0]-g.p[0],dy=p[1]-g.p[1];
 if(currentDungeon?.grid?.snap&&g.clicked.kind!=='stroke'){
  const anchor=g.items.find(i=>i.o===g.clicked)?.old||g.items[0].old;
  const [x,y]=snapPosition([anchor.x+dx,anchor.y+dy]);dx=x-anchor.x;dy=y-anchor.y;
 }
 for(const {o,old} of g.items){o.x=old.x+dx;o.y=old.y+dy;if(o.points)o.points=old.points.map(([x,y])=>[x+dx,y+dy])}render()}};
svg.onpointerup=e=>{if(!gesture)return;
 if(gesture.kind==='area'){if(gesture.pointer===e.pointerId)finishArea(point(e));return}
 if(gesture.kind==='build'){if(gesture.pointer===e.pointerId){moveBuild(point(e));finishBuild()}return}const g=gesture;gesture=null;if(g.kind==='pan'){if(!g.dragged&&(!currentDungeon||tool==='select'&&e.button===0&&!e.shiftKey)&&Math.hypot(e.clientX-g.x,e.clientY-g.y)<5){mapTooltip(g.o,point(e),e)}}else {if(g.kind==='arrow'){g.o.points[1]=point(e);if(Math.hypot(...g.o.points[1].map((v,i)=>v-g.o.points[0][i]))<1)target().splice(target().indexOf(g.o),1);save();redraw();return}if(g.kind==='duplicate'){if(g.items.length){save();redraw()}return}save();
 if(currentDungeon&&g.kind==='move'&&!g.dragged&&Math.hypot(e.clientX-g.screen[0],e.clientY-g.screen[1])<5){
  if(dungeonCard(g.clicked,point(e),e))return;
 }
 if(playing()&&g.kind==='move'&&g.dragged)tools();
 if(g.kind==='resize')tools();if(g.kind==='move'&&mode==='exp'&&Math.hypot(...point(e).map((v,i)=>(v-g.p[i])*zoom))<5&&descriptionIcon(g.clicked)){mapTooltip(g.clicked,point(e),e);return}if(g.kind==='move'&&g.clicked?.kind==='text'&&Math.hypot(...point(e).map((v,i)=>(v-g.p[i])*zoom))<5){const now=Date.now();if(lastTextClick?.id===g.clicked.id&&now-lastTextClick.time<350){lastTextClick=null;editText(g.clicked)}else lastTextClick={id:g.clicked.id,time:now}}else lastTextClick=null}};svg.onpointercancel=e=>{if(gesture?.kind==='area'){gesture=null;drawFloor();return}if(gesture?.kind==='build'){if(gesture.pointer===e.pointerId)finishBuild(true);return}const g=gesture;gesture=null;if(g?.kind==='arrow'){const a=target();a.splice(a.indexOf(g.o),1);redraw()}else if(g?.kind==='duplicate'){const ids=new Set(g.items.map(x=>x.o.id));const a=target();for(let i=a.length-1;i>=0;i--)if(ids.has(a[i].id))a.splice(i,1);clearSelection();redraw()}else if(g&&g.kind!=='pan')save()};
document.querySelectorAll('[data-mode]').forEach(b=>b.onclick=async()=>{if(!state||!assets||pending||gesture)return;if(edits.length){await flushDungeon();if(edits.length||gesture)return}if(mode===b.dataset.mode&&!history){panelCollapsed=false;syncPanel();return}undoStack=[];redoStack=[];if(failed&&currentDungeon)return;
 const wasDungeon=mode==='dungeon';mode=b.dataset.mode;resetPanels();
 if(wasDungeon||mode==='dungeon'){selectDungeon();refreshLayerMenu()}
 panelCollapsed=false;history=null;dungeonMode='play';tool='select';clearSelection();$('tip').hidden=true;document.querySelectorAll('[data-mode]').forEach(x=>{x.classList.toggle('active',x===b);x.setAttribute('aria-pressed',String(x===b))});render();tools()});$('fit').onclick=fit;
svg.addEventListener('pointerdown',()=>queueMicrotask(updateHistoryButtons));svg.addEventListener('pointerup',()=>queueMicrotask(updateHistoryButtons));svg.addEventListener('pointercancel',()=>queueMicrotask(updateHistoryButtons));$('dialog').addEventListener('close',updateHistoryButtons);
// v9: expedition logs, independent workspace windows, party marker and dungeon maps.
let arrowColor='#ff0000',arrowSize=5,dungeonId=null,dungeonMode='play',dungeonSearch='',backgroundKey='',backgroundLoading=false;
const reminderKinds=[['scout','Разведчик'],['pathfinder','Путеискатель'],['quartermaster','Интендант'],['chase','Шкала погони']];
function dayLog(d){return d.dayRolls??[['day',d.day],['night',d.night]].filter(([,v])=>v!=null).map(([kind,value])=>({id:'legacy-'+kind,kind,value,legacy:true}))}
function ensureDayLog(d){d.dayRolls??=dayLog(d)}
function recordDayRoll(d,kind,roll){ensureDayLog(d);if(roll===undefined)roll=rollDie(6);d[kind]=roll;d.dayRolls.push({id:id(),kind,value:roll,at:new Date().toISOString()})}
function showDayLog(d,p){const log=dayLog(d);const details=node('details',p,'day-log');details.open=d===history;node('summary',details,'',`Все броски день/ночь вручную (${log.length})`);if(!log.length){node('p',details,'muted','Бросков пока нет.');return}const list=node('ol',details,'day-log-list');for(const r of log){const li=node('li',list,'');node('span',li,'',`${r.kind==='day'?'День':'Ночь'}: `);node('strong',li,'',r.value);if(r.legacy)node('small',li,'muted',' (последний сохранённый результат старой версии)')}}
function createExpedition(){if(!assets.icons.length){alert('Добавьте хотя бы одну SVG-иконку в библиотеку сайта.');return}const d=$('dialog'),f=$('form'),fields=$('fields');dialogButtons('Отмена','Создать экспедицию');$('title').textContent='Новая экспедиция';d.classList.remove('faction-dialog');d.classList.add('wide');fields.replaceChildren();const inputs={};for(const [key,label,type] of [['name','Название','text'],['members','Участники','textarea'],['gameDate','Игровая дата','text'],['realDate','Реальная дата','date']]){const l=node('label',fields,'',label);const i=node(type==='textarea'?'textarea':'input',l);if(type!=='textarea')i.type=type;i.required=key==='name';inputs[key]=i}let pickedPath=assets.icons.includes(state.lastPartyIcon)?state.lastPartyIcon:assets.icons[0],color='#ff0000';const picker=node('section',fields,'party-picker');node('h3',picker,'','Иконка группы');const img=node('img',picker,'party-preview');const caption=node('p',picker,'muted');const search=field('Поиск по всем папкам','search','',()=>{},picker);const grid=node('div',picker,'icon-grid');function draw(){img.src=url(pickedPath);caption.textContent=pickedPath;grid.replaceChildren();for(const path of assets.icons.filter(p=>p.toLocaleLowerCase().includes(search.value.toLocaleLowerCase()))){const b=button('',()=>{pickedPath=path;draw()},grid);b.className='icon-tile';b.classList.toggle('active',path===pickedPath);const image=node('img',b);image.src=url(path);image.loading='lazy';image.alt='';node('span',b,'',path.split('/').pop());node('small',b,'',path.split('/').slice(1,-1).join('/'))}}search.oninput=draw;draw();const colorInput=colorField('Цвет группы',color,v=>color=v,picker);f.onsubmit=e=>{e.preventDefault();if(!inputs.name.value.trim()){inputs.name.setCustomValidity('Введите название');inputs.name.reportValidity();inputs.name.oninput=()=>inputs.name.setCustomValidity('');return}if(state.draft)return;const meta=Object.fromEntries(Object.entries(inputs).map(([k,i])=>[k,i.value]));const x=Math.max(0,Math.min(W,(svg.clientWidth/2-tx)/zoom)),y=Math.max(0,Math.min(H,(svg.clientHeight/2-ty)/zoom));const marker={id:id(),kind:'icon',party:true,x,y,path:pickedPath,size:iconSize,color:colorInput.value};state.lastPartyIcon=pickedPath;state.draft={id:id(),meta,objects:[marker],noise:0,day:null,night:null,dayRolls:[],chase:4};d.close();showRequiredLayer('icon');tool='select';clearSelection();selected=marker.id;save();redraw()};$('cancel').onclick=()=>d.close();d.oncancel=null;d.showModal()}
const floating=new Map();let floatingZ=12;
function clampFloating(w){const host=$('viewport');const width=host.clientWidth,height=host.clientHeight;const minW=Math.min(250,width),minH=Math.min(130,height);const ww=Math.min(width,Math.max(minW,w.offsetWidth)),hh=Math.min(height,Math.max(minH,w.offsetHeight));if(w.offsetWidth!==ww)w.style.width=ww+'px';if(w.offsetHeight!==hh)w.style.height=hh+'px';w.style.left=Math.max(0,Math.min(width-ww,parseFloat(w.style.left)||0))+'px';w.style.top=Math.max(0,Math.min(height-hh,parseFloat(w.style.top)||0))+'px'}
function openFloating(key,title){if(floating.has(key)){floating.get(key).box.style.zIndex=++floatingZ;return}const host=$('viewport'),box=node('section',host,'floating-rule');box.setAttribute('aria-label',title);box.style.left=(20+floating.size*28)+'px';box.style.top=(20+floating.size*26)+'px';box.style.zIndex=++floatingZ;const head=node('header',box,'floating-head');node('strong',head,'',title);const pencil=button('✎',()=>edit(),head);pencil.title='Редактировать подсказку';pencil.setAttribute('aria-label','Редактировать '+title);const close=button('×',()=>{if(entry.editing&&!confirm('Закрыть без сохранения подсказки?'))return;observer.disconnect();floating.delete(key);box.remove()},head);close.title='Закрыть';close.setAttribute('aria-label','Закрыть '+title);const body=node('div',box,'floating-body');let scale=null,output=null,reset=null,sliding=false;const entry={box,body,editing:false,refresh};floating.set(key,entry);
 if(key==='chase'){box.classList.add('chase-window');const row=node('div',body,'chase-head');node('span',row,'','Положение');output=node('output',row,'','4');scale=node('input',body,'chase-scale');scale.type='range';scale.min=1;scale.max=7;scale.step=1;scale.value=4;scale.setAttribute('aria-label','Шкала погони');scale.onpointerdown=()=>sliding=true;scale.onpointerup=scale.onpointercancel=()=>sliding=false;scale.onblur=()=>{sliding=false;refresh()};scale.oninput=()=>output.textContent=scale.value;scale.onchange=()=>{if(mode==='exp'&&state.draft&&!history&&!failed){state.draft.chase=Number(scale.value);save()}else refresh()};const labels=node('div',body,'chase-labels');for(let i=1;i<=7;i++)node('span',labels,'',i);reset=button('Начать заново · 4',()=>{if(mode==='exp'&&state.draft&&!history&&!failed){state.draft.chase=4;scale.value=4;output.textContent=4;save()}},body)}const text=node('div',body,'rich-output rule-content');let last=null;function refresh(){if(scale){const exp=mode==='exp'&&!history?state.draft:null;scale.disabled=!exp||failed;reset.disabled=scale.disabled;const v=exp?.chase??4;if(!sliding||scale.disabled){scale.value=v;output.textContent=v}}if(entry.editing)return;const v=state.ruleNotes?.[key]??'';if(v!==last){last=v;text.replaceChildren();formatRich(text,v||'Подсказка пока не заполнена. Нажмите карандаш.')}}function edit(){if(entry.editing||failed)return;entry.editing=true;const original=state.ruleNotes?.[key]??'';text.replaceChildren();const i=node('textarea',text,'rich-input');i.value=state.ruleNotes?.[key]??'';richToolbar(i,text);const row=node('div',text,'floating-actions');button('Отмена',()=>{entry.editing=false;last=null;refresh()},row);button('Сохранить',()=>{if(failed)return;if((state.ruleNotes?.[key]??'')!==original&&!confirm('Другой участник изменил подсказку. Перезаписать его изменения?'))return;state.ruleNotes??={};state.ruleNotes[key]=i.value;entry.editing=false;last=null;save();refresh()},row);i.focus()}
 box.addEventListener('pointerdown',()=>box.style.zIndex=++floatingZ);let drag=null;head.onpointerdown=e=>{if(e.button!==0||e.target.closest('button'))return;e.preventDefault();drag={x:e.clientX,y:e.clientY,l:box.offsetLeft,t:box.offsetTop};head.setPointerCapture(e.pointerId)};head.onpointermove=e=>{if(!drag)return;box.style.left=drag.l+e.clientX-drag.x+'px';box.style.top=drag.t+e.clientY-drag.y+'px';clampFloating(box)};head.onpointerup=head.onpointercancel=()=>drag=null;const observer=new ResizeObserver(()=>clampFloating(box));observer.observe(box);observer.observe(host);clampFloating(box);refresh()}
function syncFloating(){for(const f of floating.values())f.refresh()}

function syncBackground(){if(!state||!assets)return;const d=mode==='dungeon'?activeDungeon():null,key=mode==='dungeon'?(d?'dungeon:'+d.id+':'+d.image:'empty'):'world';if(key===backgroundKey)return;backgroundKey=key;floorImage=null;const bg=$('background');bg.removeAttribute('href');$('map-notice').hidden=true;if(key==='empty'){backgroundLoading=false;W=1000;H=700;fit();return}if(d&&!d.image){backgroundLoading=false;W=d.width;H=d.height;fit();return}
 backgroundLoading=true;const img=new Image();img.onload=()=>{if(backgroundKey!==key)return;backgroundLoading=false;if(d){W=d.width;H=d.height;floorImage=img}else{W=img.naturalWidth;H=img.naturalHeight;bg.setAttribute('href',img.src)}bg.setAttribute('width',W);bg.setAttribute('height',H);fit()};img.onerror=()=>{if(backgroundKey!==key)return;backgroundLoading=false;$('map-notice').textContent=d?'Не удалось загрузить изображение подземелья.':'Карта не найдена. Загрузите map_assets/map.png';$('map-notice').hidden=false};img.src=d?B+'/api/dungeon-image/'+d.image:B+'/assets/map.png'}
function dungeonControls(){const p=sectionBox('Подземелья');const d=activeDungeon();if(!d){button('Создать подземелье',()=>dungeonDialog(),p);listDrafts(node('div',p));const search=field('Поиск подземелья','search',dungeonSearch,()=>{},p);search.placeholder='Название';const list=node('div',p,'faction-list');function update(){list.replaceChildren();const all=dungeonList,q=dungeonSearch.trim().toLocaleLowerCase();const found=all.filter(item=>item.name.toLocaleLowerCase().includes(q));if(!found.length)node('p',list,'muted',all.length?'Ничего не найдено.':'Подземелий пока нет.');for(const item of found){const b=button('',()=>openDungeon(item.id),list);b.className='dungeon-item';node('strong',b,'',item.name);}}search.oninput=()=>{dungeonSearch=search.value;update()};update();return false}button('Все подземелья',async()=>{if(pending||failed)return;if(edits.length){await flushDungeon();if(edits.length||gesture)return}selectDungeon();redraw()},$('context'));node('strong',$('context'),'dungeon-name',d.name);if(playing())node('p',p,'muted','Строительство заблокировано. Перетащите монстра или нажмите на дверь, объект или комнату.');if(d.grid&&dungeonMode==='play')node('small',p,'muted','1 клетка = '+gridSettings().scale+(gridSettings().unit==='m'?' м':' фут.'));
 node('div',p,'dungeon-usage').id='dungeon-usage';updateDungeonUsage();
 if(d.description){
 const details=node('details',p);node('summary',details,'','Описание');
 details.ontoggle=()=>{if(details.open&&!details.querySelector('div'))showDescription(node('div',details,'rich-output'),d.description)};
 }const modes=node('div',$('actions'),'region-tabs');for(const [k,l] of [['play','Ведение игры'],['edit','Редактирование']]){const b=button(l,()=>{if(pending||gesture)return;cardFocus=null;stampPreview=null;dungeonMode=k;tool='select';clearSelection();$('tip').hidden=true;redraw()},modes);b.classList.toggle('active',dungeonMode===k);b.setAttribute('aria-pressed',String(dungeonMode===k))}if(dungeonMode==='edit')button('Изменить подземелье',()=>dungeonDialog(d),p);if(!p.childElementCount)p.parentElement.remove();return true}
function showDeletedDungeon(){
 dungeonList=dungeonList.filter(item=>item.id!==dungeonId);
 const url=new URL(location.href);
 if(url.searchParams.get('dungeon')===dungeonId){
  url.searchParams.delete('dungeon');window.history.replaceState(null,'',url);
 }
 selectDungeon();redraw();status('Подземелье удалено','ok');
}
async function dungeonDialog(existing){
 if(pending||failed)return;
 let description;
 try{description=await fullDescription(existing?.description)}catch(e){status(e.message,'error');return}
 if(existing&&existing!==currentDungeon||$('dialog').open)return;
 const d=$('dialog'),f=$('form'),fields=$('fields');dialogButtons('Отмена',existing?'Сохранить':'Создать подземелье');$('title').textContent=existing?'Изменить подземелье':'Создать подземелье';d.classList.remove('faction-dialog');d.classList.add('wide');fields.replaceChildren();const name=field('Название','text',existing?.name??'',()=>{},fields);name.required=true;const l=node('label',fields,'','Описание');const desc=node('textarea',l,'rich-input');desc.value=description;limitText(desc,100000);richToolbar(desc,l);const file=field(existing?'Загрузить другое изображение':'Загрузить изображение','file','',()=>{},fields);file.accept='image/png,image/jpeg';file.required=!existing;if(existing)file.disabled=!canChangeLayer('background');
 let source,columns,rows;
 if(!existing){
  const upload=file.closest('label');
  const controls=node('div',fields,'grid-fields');
  columns=field('Ширина, клеток','number',60,()=>{},controls);
  rows=field('Высота, клеток','number',40,()=>{},controls);
  for(const input of [columns,rows]){input.required=true;input.max=200}
  function chooseSource(value){
   const blank=value==='blank';
   upload.hidden=blank;file.required=!blank;file.disabled=blank;
   controls.hidden=!blank;columns.disabled=rows.disabled=!blank;
  }
  source=select('Основа',[['upload','Загрузить PNG/JPEG'],['blank','Пустая карта']],chooseSource,fields);
  fields.insertBefore(source.closest('label'),upload);chooseSource(source.value);
 }
 node('p',fields,'muted','PNG или JPEG, до 100 МиБ и 32 млн пикселей. При замене сохраняются прежние логические размеры и координаты отметок.');const msg=node('p',fields,'muted');let uploading=false;const submit=f.querySelector('button[type=submit]');function close(){if(!uploading)d.close()}$('cancel').onclick=close;d.oncancel=e=>{if(uploading)e.preventDefault()};
 if(existing){
  const remove=button('Удалить подземелье',async()=>{
   if(uploading||failed||!confirm('Удалить подземелье «'+existing.name+'» со всеми объектами и описаниями? Отменить удаление нельзя.'))return;
   uploading=true;remove.disabled=submit.disabled=$('cancel').disabled=true;
   try{
    if(edits.length)await flushDungeon();
    if(failed||edits.length)throw Error('Сначала дождитесь сохранения изменений.');
    const r=await fetch(B+'/api/dungeons'+queryID()+'&rev='+dungeonRev,{method:'DELETE',headers:{'X-Map-Write':'1'},signal:AbortSignal.timeout(20000)});
    if(r.status===409)throw Error('Подземелье изменено или удалено. Закройте окно и проверьте карту.');
    if(!r.ok)throw Error('Не удалось удалить подземелье.');
    d.close();showDeletedDungeon();
   }catch(err){msg.textContent=err.message;msg.setAttribute('role','alert')}
   finally{uploading=false;remove.disabled=submit.disabled=$('cancel').disabled=false}
  },fields);
  remove.classList.add('danger');
 }
 f.onsubmit=async e=>{e.preventDefault();if(uploading)return;if(!name.value.trim()){name.setCustomValidity('Введите название');name.reportValidity();name.oninput=()=>name.setCustomValidity('');return}uploading=true;submit.disabled=true;$('cancel').disabled=true;try{let image=existing?{image:existing.image,width:existing.width,height:existing.height}:null;const blank=source?.value==='blank';
 if(blank)image={image:'',width:Number(columns.value)*50,height:Number(rows.value)*50,grid:{...defaultGrid,visible:true,snap:true}};
 else if(file.files.length){if(file.files[0].size>100*1024*1024)throw Error('Максимальный размер файла — 100 МиБ');if(existing?.image&&!confirm('Заменить фон? Старый файл будет удалён после сохранения, отменить замену нельзя. Отметки останутся на прежних логических координатах.'))return;msg.textContent='Загрузка изображения…';const r=await fetch(B+'/api/dungeon-image',{method:'POST',headers:{'X-Map-Write':'1','Content-Type':'application/octet-stream'},body:file.files[0]});if(!r.ok)throw Error('Не удалось загрузить изображение: '+(await r.text()).slice(0,180));const data=await r.json();image={image:data.image,width:existing?.width??data.width,height:existing?.height??data.height}
 if(!existing)image.grid={...defaultGrid,step:Math.max(50,Math.ceil(Math.max(data.width,data.height)/200))};
 }if(!image)throw Error('Выберите изображение');const item={...(existing||{id:id(),objects:[],types:[],geometry:[],rooms:[]}),...image,name:name.value.trim(),description:desc.value};if(existing)currentDungeon=item;else selectDungeon(item);dungeonMode='edit';tool='select';clearSelection();d.close();if(!existing||file.files.length){undoStack=[];redoStack=[];save(false)}else save();redraw()}catch(err){msg.textContent=err.message}finally{uploading=false;submit.disabled=false;$('cancel').disabled=false}};d.showModal()}

(async()=>{try{setupWorkspace();const r=await fetch(B+'/api/state');if(!r.ok)throw Error('Ошибка загрузки');({body:state,rev}=await r.json());baseline=clone(state);assets=await (await fetch(B+'/api/assets')).json();for(const [i,p] of assets.fonts.entries()){const f=new FontFace(fontId(p),`url(${JSON.stringify(url(p))})`);document.fonts.add(f);f.load().then(()=>{if(state)render()}).catch(()=>{})}render();tools();status('Все изменения сохранены','ok');
 const key=new URLSearchParams(location.search).get('dungeon');
 if(key){document.querySelector('[data-mode="dungeon"]').click();await openDungeon(key)}else connect()
 }catch(e){status(e.message,'error');connection('Нет соединения','error')}})();
