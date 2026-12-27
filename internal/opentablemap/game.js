'use strict';

const trapStates=[['active','Активна'],['disarmed','Обезврежена'],['triggered','Сработала']];
const explorationLevels=[['unknown','Не исследована'],['partial','Частично исследована'],['explored','Исследована']];
const clearingLevels=[['unknown','Не зачищена'],['partial','Частично зачищена'],['cleared','Зачищена']];
const monsterFields={ac:'КД',attack:'Атака',damage:'Урон',morale:'Мораль',movement:'Движение',traits:'Особенности'};
function playing(){return currentDungeon&&dungeonMode==='play'}
function monster(o){return o?.kind==='icon'&&boardLayer(o)==='monsters'}
function trap(o){return !monster(o)&&(o.isTrap??o.path?.startsWith('dungeons/traps/'))}
function gameHistoryAllowed(changes){return !!changes&&(!playing()||changes.play)}
function placementLayer(path){
 if(!playing())return iconLayer(path);
 return iconLayer(path)==='monsters'?'monsters':'notes';
}
async function gameNote(icon){
 const note=icon.note;
 let text;
 try{text=await fullDescription(note?.description)}catch(e){status(e.message,'error');return}
 if(!playing()||$('dialog').open||failed)return;
 return ask('Заметка к иконке',[
  ['name','Название','text',objectTitle(icon)],
  ['summary','Краткое описание','textarea',note?.summary],
  ['description','Заметка','rich',text]
 ]);
}
function canMoveMark(o){
 return o?.gameMark&&['notes','monsters'].includes(boardLayer(o))&&canChangeLayer(boardLayer(o));
}
function removeGameMark(o){
 if(failed||!playing()||!canMoveMark(o))return;
 currentDungeon.objects=objects().filter(item=>item!==o);
 cardFocus=null;closeMapTip();save();redraw();
}
function startGameMove(e,p,o){
 if(!playing()||tool!=='select'||failed||e.button!==0||e.shiftKey)return false;
 if(!canMoveMark(o)&&!(monster(o)&&canChangeLayer('monsters')))return false;
 gesture={kind:'move',clicked:o,p,screen:[e.clientX,e.clientY],items:[{o,old:clone(o)}]};
 svg.setPointerCapture(e.pointerId);return true;
}
function gameSelect(parent,label,options,owner,key,enabled=true,targets=[owner]){
 const input=select(label,options,v=>{
  if(failed)return;
  for(const target of targets)target[key]=v;
  save();drawFloor();
  if(parent===$('tip')&&cardFocus?.icon===owner.id)tools();
 },parent);
 input.value=owner[key]??options[0][0];input.disabled=!enabled||failed;
}
function gameCheck(parent,label,owner,key,enabled=true){
 const wrap=node('label',parent,'game-check'),input=node('input',wrap);
 input.type='checkbox';input.checked=!!owner[key];input.disabled=!enabled||failed;
 node('span',wrap,'',label);
 input.onchange=()=>{
  if(failed)return;
  owner[key]=input.checked;save();drawFloor();
  if(parent===$('tip')&&cardFocus?.icon===owner.id)tools();
 };
}
function doorCard(p,e){
 if(!playing()||hiddenLayers.has('architecture'))return false;
 const grid=gridSettings(),{x,y,axis}=gridPoint(p,grid);
 const u=(p[0]-grid.x)/grid.step,v=(p[1]-grid.y)/grid.step;
 const parts=new Map(currentDungeon.geometry.map(o=>[o.id,o]));
 // The midpoint of a double door lies on a perpendicular grid line.
 const candidates=[];
 if(Math.abs(v-Math.round(v))<=.25)candidates.push(edgeID(x,Math.round(v),'h'));
 if(Math.abs(u-Math.round(u))<=.25)candidates.push(edgeID(Math.round(u),y,'v'));
 if(axis==='v')candidates.reverse();
 const door=candidates.map(key=>parts.get(key)).find(o=>o?.kind==='door');
 if(!door)return false;
 const run=doorRun(parts,door);
 const tip=startMapTip(door.type==='secret'?'Потайная дверь':'Дверь');
 gameSelect(tip,'Состояние двери',doorStates,door,'state',canChangeLayer('architecture'),run);
 positionTip(e);return true;
}
function monsterInputs(icon){
 const stats=icon.stats||{};
 return [['hp','Текущие хиты','number',stats.hp],['maxHP','Максимальные хиты','number',stats.maxHP],
  ...Object.entries(monsterFields).map(([k,label])=>[k,label,k==='traits'?'textarea':'text',stats[k]]),
  ['status','Статус','text',stats.status]];
}
async function editMonster(icon,description){
 const result=ask('Карточка монстра',[
  ['name','Имя','text',objectTitle(icon)],['summary','Краткое описание','textarea',icon.note?.summary],
  ...monsterInputs(icon),['description','Описание','rich',description]
 ]);
 const {hp,maxHP}=$('form').elements;
 hp.step=maxHP.step=1;maxHP.min=1;
 hp.oninput=maxHP.oninput=()=>hp.setCustomValidity(maxHP.value&&+hp.value>+maxHP.value?'Хиты превышают максимум':'');
 const values=await result;
 if(!values||failed||!objects().includes(icon))return;
 const {name,summary,description:text,...stats}=values;
 icon.note={...icon.note,name,summary,description:text};
 if(stats.maxHP==='')delete stats.maxHP;else stats.maxHP=Number(stats.maxHP);
 if(stats.hp==='')stats.hp=stats.maxHP??null;else stats.hp=Number(stats.hp);
 icon.stats=stats;save();redraw();
}
function healthLabel(icon){
 return 'Хиты '+(icon.stats?.hp??'—')+' / '+(icon.stats?.maxHP??'—');
}
function residentLabel(icon){
 return [objectTitle(icon),icon.stats&&healthLabel(icon),icon.stats?.status].filter(Boolean).join(' · ');
}
function monsterHealth(parent,icon){
 const enabled=playing()&&!failed&&canChangeLayer('monsters');
 const row=node('div',parent,'game-health');
 node('strong',row,'',healthLabel(icon));
 if(enabled){
  for(const [delta,label] of [[-1,'−1'],[1,'+1']]){
   const b=button(label,()=>{
    if(failed)return;
    const stats=icon.stats||{};
    const hp=Math.max(0,Math.min(stats.maxHP??Infinity,(stats.hp??0)+delta));
    if(stats.hp===hp)return;
    icon.stats={...stats,hp};save();
    row.querySelector('strong').textContent=healthLabel(icon);
    if(parent===$('tip')&&cardFocus)tools();
   },row);
   b.setAttribute('aria-label',delta<0?'Убрать хит':'Добавить хит');
  }
 }
 if(icon.stats?.status)node('div',parent,'game-status',icon.stats.status);
 if(enabled)button('Хиты и статус',async()=>{
  closeMapTip();
  const stats=icon.stats||{};
  const result=ask('Хиты и статус',[['hp','Текущие хиты','number',stats.hp],['status','Статус','text',stats.status]]);
  const hp=$('form').elements.hp;hp.step=1;
  if(stats.maxHP!=null)hp.max=stats.maxHP;
  const v=await result;
  if(!v||failed||!objects().includes(icon))return;
  icon.stats={...stats,hp:v.hp===''?stats.hp??null:Number(v.hp),status:v.status.trim()};
  save();openCard({icon:icon.id});
 },parent);
}
function trapPanel(parent,icon){
 const enabled=canChangeLayer(boardLayer(icon));
 gameSelect(parent,'Состояние ловушки',trapStates,icon,'trapState',enabled);
 gameCheck(parent,'Обнаружена',icon,'discovered',enabled);
}
function objectGameDetails(box,icon){
 if(monster(icon)){
  monsterHealth(box,icon);
  const list=node('dl',box,'monster-stats');
  for(const [key,label] of Object.entries(monsterFields)){
   node('dt',list,'',label);node('dd',list,'',icon.stats?.[key]||'—');
  }
 }else if(trap(icon))trapPanel(box,icon);
 if(icon.memo)node('p',box,'card-summary',icon.memo);
 if(playing()&&!failed&&canChangeLayer('notes')&&canChangeLayer(boardLayer(icon))){
  button(icon.note?'Изменить заметку':'Добавить заметку',async()=>{
   const note=await gameNote(icon);
   if(!note||failed||!objects().includes(icon))return;
   icon.note={...icon.note,...note};save();tools();
  },box);
  button('Быстрая пометка',async()=>{
   const v=await ask(objectTitle(icon),[['memo','Пометка','textarea',icon.memo]]);
   if(v&&!failed&&objects().includes(icon)){icon.memo=v.memo.trim();save();tools()}
  },box);
  if(canMoveMark(icon))button('Удалить иконку',()=>removeGameMark(icon),box).className='danger';
 }
}
function roomProgress(r){
 return [explorationLevels.find(([key])=>key===r.exploration)?.[1],
  clearingLevels.find(([key])=>key===r.clearing)?.[1],r.danger?'Опасность':''].filter(Boolean).join(' · ');
}
function roomGameDetails(box,r){
 const enabled=canChangeLayer('notes')&&!failed;
 const progress=node('div',box,'room-progress');
 gameSelect(progress,'Исследование',explorationLevels,r,'exploration',enabled);
 gameSelect(progress,'Зачистка',clearingLevels,r,'clearing',enabled);
 gameCheck(progress,'Опасность',r,'danger',enabled);
 const actions=node('div',box,'region-tabs');
 if(enabled){
  button('Добавить запись',()=>addRoomEntry(r),actions);
  button('Изменить добычу',async()=>{
   let details;
   try{details=await roomDetails(r)}catch(e){status(e.message,'error');return}
   if(!rooms().includes(r)||$('dialog').open)return;
   const v=await ask('Добыча в комнате',[['treasure','Оставшиеся сокровища','textarea',details.treasure]]);
   if(!v||failed||!rooms().includes(r))return;
   r.description=JSON.stringify({...details,treasure:v.treasure});save();tools();
  },actions);
 }
 if(r.journal?.length){
  node('h4',box,'','Журнал комнаты');
  const log=node('div',box,'room-journal');
  for(const entry of [...r.journal].reverse()){
   const row=node('div',log);
   node('time',row,'',new Date(entry.date).toLocaleDateString('ru-RU')).dateTime=entry.date;
   node('span',row,'',entry.text);
  }
 }
}
async function addRoomEntry(r){
 closeMapTip();
 const result=ask(roomTitle(r),[['entry','Запись в журнал','textarea']]);
 const entry=$('form').elements.entry;entry.required=true;entry.maxLength=500;
 const v=await result;
 if(!v?.entry.trim()||failed||!rooms().includes(r))return;
 (r.journal??=[]).push({date:new Date().toISOString(),text:v.entry.trim()});
 save();openCard({room:r.id});
}
