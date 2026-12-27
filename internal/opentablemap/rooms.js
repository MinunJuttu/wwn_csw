'use strict';

let cardFocus=null,roomSearch='',areaTarget=null,subtractArea=false;
const roomFields={text:'Полное описание',residents:'Обитатели',treasure:'Сокровища',traps:'Ловушки',secrets:'Секреты',links:'Связи',notes:'Заметки'};
function rooms(){return currentDungeon?.rooms||[]}
function roomTitle(r){return String(r.number).padStart(2,'0')+'. '+r.name}
function objectTitle(o){return o.note?.name||o.path.split('/').pop().replace(/\.[^.]+$/,'')}
function roomAt(p){
 const {x,y}=gridPoint(p,gridSettings());
 return rooms().find(r=>r.rows.some(([row,a,b])=>row===y&&a<=x&&x<=b));
}
function residents(r){
 const grid=gridSettings();
 return objects().filter(o=>{
  if(o.kind!=='icon'||!visible(o)||boardLayer(o)!=='monsters')return false;
  const {x,y}=gridPoint([o.x,o.y],grid);
  return r.rows.some(([row,a,b])=>row===y&&a<=x&&x<=b);
 });
}

// Inclusive horizontal runs keep irregular rooms independent of floor tiles.
function roomAnchor(r){
 const [y,a,b]=r.rows[Math.floor(r.rows.length/2)];
 return [(a+b+1)/2,y+.5];
}
function drawRooms(c,g){
 const area=gesture?.kind==='area'?gesture:null;
 c.save();c.translate(g.x,g.y);c.scale(g.step,g.step);
 const px=g.step*zoom;
 for(const r of rooms()){
  const active=cardFocus?.room===r.id||tool==='area'&&areaTarget===r.id;
  if(active||tool==='area'){
   c.fillStyle=active?'#12725950':'#12725920';
   for(const [y,a,b] of r.rows)c.fillRect(a,y,b-a+1,1);
  }
  if(hiddenLayers.has('numbers')||px<5)continue;
  const [x,y]=roomAnchor(r),label=String(r.number).padStart(2,'0');
  const size=Math.max(10,Math.min(18,px*.52))/px;
  c.font='bold '+size+'px sans-serif';c.textAlign='center';c.textBaseline='middle';
  const w=c.measureText(label).width+size*.6;
  c.fillStyle=r.danger?'#922d20':active?'#995022':'#183d34';c.fillRect(x-w/2,y-size*.72,w,size*1.44);
  c.fillStyle='#fffaf0';c.fillText(label,x,y);
 }
 if(area){
  const {left,top,right,bottom}=area;
  c.fillStyle=tool!=='capture'&&subtractArea?'#b5332855':'#c48f2755';
  c.strokeStyle=tool!=='capture'&&subtractArea?'#a23020':'#976116';c.lineWidth=2/px;
  c.fillRect(left,top,right-left+1,bottom-top+1);
  c.strokeRect(left,top,right-left+1,bottom-top+1);
 }
 c.restore();
}
function chooseArea(r,remove=false){
 if(!checkLayer('notes')||gesture)return;
 areaTarget=r?.id;subtractArea=remove;
 activateTool('area');
}
function beginArea(e,p){
 if(tool!=='capture'&&!checkLayer('notes')||p[0]<0||p[1]<0||p[0]>=W||p[1]>=H)return;
 gesture={kind:'area',pointer:e.pointerId,start:gridPoint(p,gridSettings())};
 svg.setPointerCapture(e.pointerId);moveArea(p);
}
function moveArea([x,y]){
 const a=gesture.start,b=gridPoint([Math.max(0,Math.min(W-.001,x)),Math.max(0,Math.min(H-.001,y))],gridSettings());
 Object.assign(gesture,{left:Math.min(a.x,b.x),right:Math.max(a.x,b.x),top:Math.min(a.y,b.y),bottom:Math.max(a.y,b.y)});
 drawFloor();
}
function finishArea(p){
 moveArea(p);
 const {left,right,top,bottom}=gesture;
 gesture=null;drawFloor();
 if(tool==='capture'){saveTemplate({box:{left,right,top,bottom}});return}
 const r=rooms().find(item=>item.id===areaTarget);
 if(areaTarget&&!r){activateTool('select');return}
 if((right-left+1)*(bottom-top+1)>40000){status('Выберите не более 40 000 клеток.','error');return}
 if(!subtractArea&&rooms().some(other=>other!==r&&other.rows.some(([y,a,b])=>y>=top&&y<=bottom&&a<=right&&b>=left))){
  status('В выделении есть клетки другой комнаты. Измените выделение.','error');return;
 }
 const rows=[];
 for(const [y,a,b] of r?.rows||[]){
  if(y<top||y>bottom||b<left||a>right)rows.push([y,a,b]);
  else{
   if(a<left)rows.push([y,a,left-1]);
   if(b>right)rows.push([y,right+1,b]);
  }
 }
 if(!subtractArea)for(let y=top;y<=bottom;y++)rows.push([y,left,right]);
 if(!rows.length){status('В комнате должна остаться хотя бы одна клетка.','error');return}
 const merged=[];
 for(const run of rows.sort((a,b)=>a[0]-b[0]||a[1]-b[1])){
  const prev=merged.at(-1);
  if(prev&&prev[0]===run[0]&&prev[2]+1===run[1])prev[2]=run[2];
  else merged.push(run);
 }
 if(!r){editRoom(null,merged);return}
 r.rows=merged;save();openCard({room:r.id});
}
async function roomDetails(r){
 const text=await fullDescription(r.description);
 return text?JSON.parse(text):{};
}
async function editRoom(r,rows){
 if(!checkLayer('notes')||failed)return;
 const d=currentDungeon;
 let data={};
 try{if(r)data=await roomDetails(r)}catch(e){status(e.message,'error');return}
 if($('dialog').open||d!==currentDungeon||r&&!rooms().includes(r))return;
 let number=1;
 while(rooms().some(o=>o.number===number))number++;
 const result=ask(r?'Изменить комнату':'Новая комната',[
  ['number','Номер','number',r?.number??number],['name','Название','text',r?.name],
  ['summary','Краткое описание','textarea',r?.summary],
  ...Object.entries(roomFields).map(([k,label])=>[k,label,k==='text'?'rich':'textarea',data[k]])
 ]);
 const form=$('form'),input=form.elements.namedItem('number');
 input.required=true;input.min=1;input.step=1;
 input.oninput=()=>input.setCustomValidity(rooms().some(o=>o!==r&&o.number===Number(input.value))?'Этот номер уже занят':'');
 const name=form.elements.namedItem('name');
 name.oninput=()=>name.setCustomValidity(name.value.trim()?'':'Введите название');
 const values=await result;
 if(!values||currentDungeon!==d||failed)return;
 const room=r||{id:id(),rows};
 const {number:num,name:title,summary,...details}=values;
 Object.assign(room,{number:Number(num),name:title.trim(),summary,description:JSON.stringify(details)});
 if(!r)d.rooms.push(room);
 save();openCard({room:room.id});
}
function roomContents(){
 const p=sectionBox('Комнаты','room-index');
 if(dungeonMode==='edit'){
  if(tool==='area'){
   const target=rooms().find(r=>r.id===areaTarget);
   node('strong',p,'',target?roomTitle(target):'Новая комната');
   node('p',p,'muted',(subtractArea?'Уберите':'Выделите')+' клетки прямоугольником. Пол и стены сохранятся.');
   button('Отменить выделение',()=>activateTool('select'),p);
  }else button('Добавить комнату',()=>chooseArea(null),p).className='primary';
 }
 if(!rooms().length){node('p',p,'muted','Комнат пока нет.');return}
 const input=field('Номер или название','search',roomSearch,()=>{},p);
 const list=node('div',p,'room-list');
 function update(){
  list.replaceChildren();
  const q=roomSearch.trim().toLowerCase();
  for(const r of [...rooms()].sort((a,b)=>a.number-b.number)){
   if(!roomTitle(r).toLowerCase().includes(q)&&String(r.number)!==q)continue;
   const b=button(roomTitle(r),()=>jumpRoom(r),list);
   b.classList.toggle('active',r.id===cardFocus?.room);
  }
  if(!list.childElementCount)node('p',list,'muted','Комната не найдена');
 }
 input.oninput=()=>{roomSearch=input.value;update()};
 input.onkeydown=e=>{if(e.key==='Enter'){e.preventDefault();list.querySelector('button')?.click()}};
 update();
}
function jumpRoom(r){
 if(gesture||backgroundLoading)return;
 const width=svg.clientWidth,height=svg.clientHeight;
 openCard({room:r.id});
 const g=gridSettings(),[x,y]=roomAnchor(r);
 fitBoard=false;zoom=Math.max(zoom,Math.min(20,32/g.step));
 tx=width/2-(g.x+x*g.step)*zoom;
 ty=height/2-(g.y+y*g.step)*zoom;
 transform();render();
}
function dungeonCard(o,p,e){
 if(tool!=='select')return false;
 if(playing()&&!failed&&canMoveMark(o)&&['arrow','stroke'].includes(o.kind)){
  const tip=startMapTip(o.kind==='arrow'?'Стрелка':'Мазок кисти');
  button('Удалить',()=>removeGameMark(o),tip).className='danger';
  positionTip(e);return true;
 }
 const icon=monster(o)||o?.kind==='icon'&&trap(o)?o:descriptionIcon(o)||(o?.kind==='icon'?o:null);
 if(!icon&&doorCard(p,e))return true;
 if(hiddenLayers.has('notes'))return false;
 const r=icon?null:roomAt(p);
 if(!icon&&!r)return false;
 const tip=startMapTip(icon?objectTitle(icon):roomTitle(r));
 const summary=icon?icon.note?.summary:r.summary;
 if(summary)node('div',tip,'card-summary',summary);
 if(r){
  node('p',tip,'muted','Обитателей на карте: '+residents(r).length);
  if(roomProgress(r))node('div',tip,r.danger?'game-danger':'game-status',roomProgress(r));
 }else if(monster(icon))monsterHealth(tip,icon);
 else if(trap(icon)&&playing())trapPanel(tip,icon);
 const focus=icon?{icon:icon.id}:{room:r.id};
 const actions=node('div',tip,'region-tabs');
 button('Подробнее',()=>openCard(focus),actions).className='primary';
 if(playing()&&r&&!failed&&canChangeLayer('notes'))button('Добавить запись',()=>addRoomEntry(r),actions);
 if(!failed&&dungeonMode==='edit'&&canChangeLayer('notes')&&(!icon||editable(icon))){
  button('Изменить',()=>{closeMapTip();if(icon)editCardIcon(icon);else editRoom(r)},actions);
 }
 positionTip(e);return true;
}
function editCardIcon(icon){
 clearSelection();selected=icon.id;redraw();editDescription();
}
function openCard(focus){
 closeMapTip();clearSelection();cancelAlignment();tool='select';
 cardFocus=focus;inspectorCollapsed=false;inspecting=true;
 redraw();$('inspector').scrollTop=0;
}
function closeCard(){cardFocus=null;closeMapTip();tools()}
function cardInspector(right){
 if(!cardFocus||hiddenLayers.has('notes')){
  cardFocus=null;return;
 }
 const r=rooms().find(r=>r.id===cardFocus.room);
 const icon=objects().find(o=>o.id===cardFocus.icon&&visible(o));
 if(!r&&!icon){cardFocus=null;return}
 const box=node('section',right,'dungeon-card');right.prepend(box);
 const head=node('div',box,'map-tip-heading');
 node('h3',head,'',r?roomTitle(r):objectTitle(icon));
 const close=button('×',closeCard,head);close.className='map-tip-close';close.setAttribute('aria-label','Закрыть карточку');
 const summary=r?r.summary:icon.note?.summary;
 if(summary)node('p',box,'card-summary',summary);
 if(!failed&&dungeonMode==='edit'&&canChangeLayer('notes')&&(!icon||editable(icon))){
  const actions=node('div',box,'region-tabs');
  button('Изменить',()=>r?editRoom(r):editCardIcon(icon),actions);
  if(r){
   button('Сохранить комнату как шаблон',()=>saveTemplate({room:r}),actions);
   button('Добавить клетки',()=>chooseArea(r),actions);
   button('Убрать клетки',()=>chooseArea(r,true),actions);
   button('Удалить комнату',()=>{
    if(!confirm('Удалить карточку «'+roomTitle(r)+'»? Пол и объекты останутся.'))return;
    currentDungeon.rooms=rooms().filter(item=>item!==r);cardFocus=null;save();redraw();
   },actions).className='danger';
  }
 }
 if(icon){
  objectGameDetails(box,icon);
  if(icon.note?.description)showDescription(node('div',box,'rich-output'),icon.note.description);
  else node('p',box,'muted','Описание пока не добавлено.');
  return;
 }
 roomGameDetails(box,r);
 const body=node('div',box);body.textContent='Загрузка…';
 roomDetails(r).then(details=>{
  if(!body.isConnected)return;
  body.replaceChildren();
  for(const [key,label] of Object.entries(roomFields)){
   const inhabitants=key==='residents'?residents(r):[];
   if(!details[key]&&!inhabitants.length&&key!=='text')continue;
   node('h4',body,'',label);
   if(details[key])formatRich(node('div',body,'rich-output'),details[key]);
   else if(key==='text')node('p',body,'muted','Описание пока не добавлено.');
   for(const o of inhabitants)button(residentLabel(o),()=>openCard({icon:o.id}),body);
  }
 }).catch(e=>body.textContent=e.message);
}
document.addEventListener('keydown',e=>{
 if(e.key!=='Escape'||!currentDungeon||$('dialog').open||gesture)return;
 if(!$('tip').hidden){closeMapTip();return}
 if(cardFocus)closeCard();
 else if(tool==='area')activateTool('select');
});
