'use strict';

// Local UI choices only. Never include these in saved map or dungeon revisions.
let inspectorCollapsed=false, factionChoice=null, lastContext='';
const paths={
 view:'M3 5l6-2 6 2 6-2v16l-6 2-6-2-6 2z M9 3v16 M15 5v16',
 edit:'M4 16L17 3l4 4L8 20l-5 1z M14 6l4 4',
 exp:'M7 3c-3 0-5 8-3 11l5 1C13 9 10 3 7 3z M4 17l4 1-1 3-4-1z M17 2c-3 0-5 6-2 10l5-1c2-4 0-9-3-9z M16 15l4-1 1 3-4 1z',
 faction:'M5 22V4c6-5 9 4 15 0v11c-6 4-9-5-15 0',
 dungeon:'M3 4v5h5V4h3v5h3V4h3v5h4V4 M3 9v12h18V9 M10 21v-5a2 2 0 0 1 4 0v5',
 layers:'M2 7l10-5 10 5-10 5z M2 12l10 5 10-5 M2 17l10 5 10-5',
 fullscreen:'M3 9V3h6 M15 3h6v6 M21 15v6h-6 M9 21H3v-6',
 search:'M18 10a8 8 0 1 1-16 0 8 8 0 1 1 16 0 M16 16l6 6',
 left:'M2 4h20v16H2z M9 4v16',right:'M2 4h20v16H2z M15 4v16',
 'Выбор / перемещение':'M3 3l17 7-7 3-3 7z M13 13l7 7',
 'Кисть':'M8 14L18 3q4-2 3 3L11 17 M11 17q-1 5-9 4c4-2 1-9 6-7z',
 'Стрелка':'M4 20L20 4 M7 4h13v13','Текст':'M4 7V4h16v3 M12 4v16 M8 20h8',
 'Иконка с заметкой':'M4 3h16v13h-9l-5 5v-5H4z M8 8h8 M8 12h5',
 'Иконка':'M12 2l6 9H6z M3 14h7v7H3z M21 17.5a3.5 3.5 0 1 1-7 0 3.5 3.5 0 1 1 7 0',
 'Прямоугольник':'M3 4h18v16H3z',
 'Квадратная кисть':'M3 3h18v18H3z M12 3v18 M3 12h18',
 'Круглая кисть':'M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0',
 'Заливка':'M3 13l10-10 8 8-10 10z M4 3l8 8 M17 20h5 M6 16h10',
 'Ластик':'M3 14L14 3l7 7-11 11H9z M7 10l7 7 M10 21h11',
 'Стена':'M2 4h20v16H2z M2 9h20M2 15h20M8 4v5m8 0v6m-8 0v5',
 'Дверь':'M5 21V3h14v18 M2 21h20 M14 12h1',
 'Лестница':'M2 21h5v-6h5V9h5V3h5',
 'Разведчик':'M2 12Q12-3 22 12Q12 27 2 12z M15 12a3 3 0 1 1-6 0 3 3 0 1 1 6 0',
 'Путеискатель':'M22 12a10 10 0 1 1-20 0 10 10 0 1 1 20 0 M17 7l-3 7-7 3 3-7z',
 'Интендант':'M4 21V8q0-4 8-4t8 4v13z M8 21v-7h8v7 M10 9h4',
 'Шкала погони':'M2 5l7 7-7 7 M10 5l7 7-7 7 M22 4v16',
 'Погода':'M6 17a4 4 0 1 1 1-8 6 6 0 1 1 12 1 4 4 0 0 1-1 7z',
 dice:'M3 3h18v18H3z M8 8h.5 M12 12h.5 M16 16h.5 M8 16h.5 M16 8h.5'
};
function symbolFor(host,key){
 if(!Object.hasOwn(paths,key))return;
 const icon=el('svg',{viewBox:'0 0 24 24',class:'ui-icon','aria-hidden':'true'});
 el('path',{d:paths[key]},icon);
 host.prepend(icon);
}
function setupAtlas(){
 document.querySelectorAll('nav button').forEach(b=>symbolFor(b,b.dataset.mode));
 symbolFor(document.querySelector('#layers-menu summary'),'layers');
 symbolFor($('finder'),'search');
 const full=$('fullscreen');
 full.hidden=!document.fullscreenEnabled;
 symbolFor(full,'fullscreen');
 full.onclick=async()=>{
  try{if(document.fullscreenElement)await document.exitFullscreen();else await document.documentElement.requestFullscreen()}
  catch{status('Полноэкранный режим недоступен','error')}
 };
 document.addEventListener('fullscreenchange',()=>{
  full.title=document.fullscreenElement?'Выйти из полноэкранного режима':'На весь экран';
  full.setAttribute('aria-label',full.title);
 });
 setupSearch();
 setupGrip('panel-resizer',panel,1);
 setupGrip('right-grip',$('inspector'),-1);
 $('inspector-toggle').onclick=()=>{
  inspectorCollapsed=!$('inspector').hidden;
  inspecting=!inspectorCollapsed;
  syncPanel();
 };
 $('panel-toggle').onclick=()=>{
  if(compactEditor.matches&&inspecting){inspecting=false;panelCollapsed=false}
  else panelCollapsed=!panelCollapsed;
  syncPanel();
 };
}
function setupGrip(id,side,sign){
 const grip=$(id),min=Number(grip.getAttribute('aria-valuemin'));
 let start;
 function set(width){
  const max=Math.max(min,Math.min(620,Math.floor($('workspace').clientWidth*.38)));
  const size=Math.round(Math.max(min,Math.min(max,width)));
  $('workspace').style.setProperty('--'+side.id+'-width',size+'px');
  grip.setAttribute('aria-valuenow',size);
  grip.setAttribute('aria-valuemax',max);
 }
 grip.onpointerdown=e=>{
  if(e.button!==0)return;
  e.preventDefault();start={x:e.clientX,width:side.offsetWidth};grip.setPointerCapture(e.pointerId);
 };
 grip.onpointermove=e=>{if(start)set(start.width+sign*(e.clientX-start.x))};
 grip.onlostpointercapture=()=>{start=null};
 grip.onkeydown=e=>{
  if(!['ArrowLeft','ArrowRight'].includes(e.key))return;
  e.preventDefault();set(side.offsetWidth+sign*(e.key==='ArrowRight'?20:-20));
 };
}
function resetPanels(){
 panelCollapsed=inspectorCollapsed=inspecting=false;
 panel.scrollTop=$('inspector').scrollTop=0;
 $('query').value='';$('results').hidden=true;
}
function syncPanel(){
 const right=$('inspector'),hasRight=!!right.childElementCount,small=compactEditor.matches;
 if(!hasRight)inspecting=false;
 panel.hidden=!panel.childElementCount||panelCollapsed||(small&&inspecting);
 right.hidden=!hasRight||inspectorCollapsed||(small&&!inspecting);
 function toggle(id,side,label,key){
  const b=$(id);
  b.hidden=!side.childElementCount;
  b.textContent=label;
  symbolFor(b,key);
  b.setAttribute('aria-expanded',String(!side.hidden));
 }
 toggle('panel-toggle',panel,'Инструменты','left');
 toggle('inspector-toggle',right,mode==='exp'?'Ход экспедиции':mode==='faction'?'Сводка':'Свойства','right');
 for(const [id,side] of [['panel-resizer',panel],['right-grip',right]]){
  const grip=$(id);
  grip.hidden=small||side.hidden;
  if(!grip.hidden)grip.setAttribute('aria-valuenow',side.offsetWidth);
 }
}
function buildInspector(){
 const right=$('inspector'),editing=currentDungeon&&dungeonMode==='edit'&&!failed&&!dungeonRecovery;
 if(!editing)cancelAlignment();
 const context=[mode,dungeonId,dungeonMode,selected,tool,factionChoice].join('/');
 const keys=['properties','Новый текст','Новая иконка','Кисть','Стрелка','Заметки','Справки объектов'];
 const sections=[...panel.querySelectorAll('[data-section]')].filter(s=>keys.includes(s.dataset.section));
 for(const section of sections){
  right.append(section);
 }
 if(currentDungeon)cardInspector(right);
 const note=!currentDungeon&&selected&&descriptionIcon(objects().find(o=>o.id===selected))?.note;
 if(note){
  const body=right.querySelector('[data-section="Справки объектов"] .section-body,[data-section="Заметки"] .section-body');
  if(body){
   const info=document.createElement('div');
   node('strong',info,'',note.name);
   showDescription(node('div',info,'rich-output'),note.description);
   body.prepend(info);
  }
 }
 if(editing)right.append(gridPanel());
 if((mode==='exp'||mode==='faction')&&tool!=='select'){
  // Keep the tool being edited above long day logs and faction records.
  right.prepend(...sections);
 }
 if(context!==lastContext){
  if(selected||tool!=='select'||editing)inspectorCollapsed=false;
  lastContext=context;
 }
 const empty=mode==='dungeon'&&!currentDungeon;
 $('empty-board').hidden=!empty||!!failed||!!dungeonRecovery;
 $('empty-board').replaceChildren();
 if(!$('empty-board').hidden){
  node('h2',$('empty-board'),'',dungeonList.length?'Выберите подземелье':'Подземелий пока нет');
  button('Создать подземелье',()=>dungeonDialog(),$('empty-board')).className='primary';
 }
 document.querySelector('.zoom-group').hidden=empty;
 $('finder').hidden=!['view','edit','faction'].includes(mode)||!!history;
 $('query').placeholder=mode==='faction'?'Найти фракцию':'Поиск по названию';
 $('changes').hidden=mode==='view'||!!history||mode==='dungeon'&&!currentDungeon;
 for(const b of panel.querySelectorAll('button:not(.section-toggle)')){
  const name=b.textContent;
  symbolFor(b,['Случайные встречи','Особые встречи'].includes(name)?'dice':name);
 }
}

function setupSearch(){
 const input=$('query'),results=$('results');
 function search(){
  results.replaceChildren();
  const term=input.value.trim().toLocaleLowerCase();
  results.hidden=!term||!state||!assets;
  if(results.hidden)return;
  const factions=mode==='faction';
  const items=factions?state.factions||[]:state.objects;
  for(const item of items){
   const label=factions?item.name:item.note?.name||factionRecord(item.link)?.record.name||(item.kind==='text'?item.text:'');
   if(!label?.toLocaleLowerCase().includes(term))continue;
   button(label,()=>{
    if(gesture||failed||pending||history||currentDungeon)return;
    results.hidden=true;input.blur();
    if(factions){chooseFaction(item.id);return}
    const o=state.objects.find(x=>x.id===item.id);
    if(!o)return;
    showRequiredLayer(layerKey(o));clearSelection();tool='select';
    if(mode==='edit'&&editable(o))selected=o.id;
    fitBoard=false;zoom=Math.max(.65,zoom);
    tx=svg.clientWidth/2-o.x*zoom;ty=svg.clientHeight/2-o.y*zoom;
    closeMapTip();transform();redraw();
    const r=svg.getBoundingClientRect();
    mapTooltip(o,[o.x,o.y],{clientX:r.left+r.width/2,clientY:r.top+r.height/2});
   },results);
   if(results.childElementCount===50)break;
  }
  if(!results.childElementCount)node('p',results,'muted','Ничего не найдено');
 }
 input.oninput=input.onfocus=search;
 $('finder').onkeydown=e=>{
  if(e.key==='Escape'){results.hidden=true;input.blur()}
  if(results.hidden)return;
  if(e.key==='Enter'&&e.target===input)results.querySelector('button')?.click();
  if(e.key==='ArrowDown'||e.key==='ArrowUp'){
   e.preventDefault();
   const next=e.key==='ArrowDown'?e.target.nextElementSibling:e.target.previousElementSibling;
   (e.target===input?results.querySelector('button'):next||input)?.focus();
  }
 };
 $('finder').onfocusout=e=>{if(!$('finder').contains(e.relatedTarget))results.hidden=true};
 results.onmousedown=e=>e.preventDefault();
 document.addEventListener('keydown',e=>{
  if(e.key==='/'&&!e.metaKey&&!e.ctrlKey&&!e.altKey&&!$('finder').hidden&&!$('dialog').open&&!e.target.closest('input,textarea,select,[contenteditable]')){
   e.preventDefault();input.focus();input.select();
  }
 });
}
function expeditionPanel(d){
 const ctx=$('context');
 const title=node('strong',ctx,'exp-name',d.meta.name);
 title.title=d.meta.name;
 button('Участники',()=>{
  const tip=startMapTip(d.meta.name);
  for(const [key,label] of [['members','Участники'],['gameDate','Игровая дата'],['realDate','Реальная дата']]){
   node('strong',tip,'field-label',label);node('div',tip,'meta-value',d.meta[key]||'—');
  }
  const r=svg.getBoundingClientRect();positionTip({clientX:r.left,clientY:r.top});
 },ctx);
 button('Завершить экспедицию',finishExpedition,$('actions')).className='finish';
 const regions=sectionBox('Регионы для бросков','regions',$('inspector'));
 regionSelect('special',d,regions,'Особые встречи');
 regionSelect('weather',d,regions,'Погода');
 const p=sectionBox('Ход экспедиции','progress',$('inspector'));
 const noise=d.noise??0;
 node('strong',p,'','Уровень шума · '+noise+' из 6');
 const scale=node('div',p,'noise-scale');
 scale.setAttribute('role','group');scale.setAttribute('aria-label','Уровень шума');
 for(let i=0;i<=6;i++){
  const b=button(String(i),()=>{d.noise=i;save();tools();$('inspector').querySelector('.noise-scale').children[i].focus()},scale);
  b.classList.toggle('active',noise===i);b.setAttribute('aria-pressed',String(noise===i));
 }
 button('Новый день',()=>{newDay(d);save();tools()},p).className='primary';
 showNewDays(d,p);
}
function chooseFaction(fid){
 if(gesture||failed||!state.factions?.some(f=>f.id===fid))return;
 factionChoice=fid;inspectorCollapsed=false;inspecting=compactEditor.matches;
 tool='select';clearSelection();redraw();$('inspector').scrollTop=0;
}
function factionControls(){
 const p=sectionBox('Фракции'),fs=state.factions||[],order=state.factionInitiative||[];
 button('Создать фракцию',()=>factionSheet(),p).className='primary';
 const linked=state.objects.find(o=>o.id===selected)?.link?.fid;
 const ranks=new Map(order.map((r,i)=>[r.id,i]));
 const sorted=[...fs].sort((a,b)=>(ranks.get(a.id)??Infinity)-(ranks.get(b.id)??Infinity));
 const current=fs.find(f=>f.id===(linked||factionChoice))||sorted[0];
 if(order.length)node('strong',p,'field-label','Порядок хода');
 const list=node('div',p,'faction-list');
 if(!fs.length)node('p',list,'muted','Фракций пока нет.');
 for(const f of sorted){
  const b=button('',()=>chooseFaction(f.id),list);
  b.className='league';b.setAttribute('aria-pressed',String(f===current));
  symbolFor(b,'faction');node('span',b,'',f.name);b.title='Сила '+f.force+' · Хитрость '+f.cunning+' · Богатство '+f.wealth+' · HP '+factionTotals(f).hp;
  const r=order[ranks.get(f.id)];
  if(r)node('strong',b,'',r.rolls[0]+(r.rolls.length>1?' ['+r.rolls.slice(1).join(', ')+']':''));
 }
 const init=button('Определить инициативу · d8',()=>{state.factionInitiative=factionInitiative(fs);save();tools()},p);
 init.disabled=!fs.length;
 if(order.length)button('Очистить инициативу',()=>{delete state.factionInitiative;save();tools()},p);
 node('p',p,'muted','Отметки видны во всех режимах. Менять их можно только во «Фракциях».');
 if(current){
  factionChoice=current.id;
  factionSummary(current);
 }
}
function factionSummary(f){
 const right=$('inspector'),p=sectionBox(f.name,'faction-summary',right);
 button('Открыть лист фракции',()=>factionView(f.id),p).className='primary';
 for(const [key,label] of [['base','Главная база'],['goal','Главная цель']]){
  const block=node('div',p,'meta-value');
  node('div',block,'muted',label);node('span',block,'',f[key]||'—');
 }
 const stats=node('div',p,'stat-strip');
 for(const [key,label] of factionStats){
  const cell=node('div',stats);
  node('strong',cell,'',factionValue(f[key]));node('small',cell,'',label);
 }
 const totals=factionTotals(f);
 node('div',p,'','HP '+totals.hp+' · Магия: '+(f.magic||'Нет'));
 node('div',p,'','Сокровища: '+(f.treasure??0)+' · Прибыль: '+totals.income.toLocaleString('ru-RU'));
 for(const [key,config] of Object.entries(factionRows)){
  const records=f[key]||[],body=sectionBox(config.title+' · '+records.length,key,right);
  if(!records.length)node('p',body,'muted','Нет записей');
  for(const r of records){
   const marker=factionMarker({fid:f.id,key,rid:r.id});
   const row=node('div',body,'asset-row'),{currentHP,maxHP}=recordHP(r);
   if(r.iconPath){const img=node('img',row);img.src=url(r.iconPath);img.alt=''}
   node('span',row,'',r.name||'Без названия');
   node('small',row,'',currentHP+' / '+maxHP+' HP');
   if(marker){
    const find=button('',()=>{if(!gesture)focusFactionMarker(marker)},row);
    find.title='Найти на карте: '+r.name;find.setAttribute('aria-label',find.title);symbolFor(find,'search');
   }
   const meter=node('progress',body);meter.max=Math.max(1,maxHP);meter.value=currentHP;
   meter.setAttribute('aria-label',r.name+' · HP');
  }
 }
}
