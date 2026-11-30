'use strict';
(() => {
const $ = id => document.getElementById(id);
const types = [2,4,6,8,10,12,20,100];
const shapes = {
  2:['M24 3A21 21 0 1 1 24 45A21 21 0 1 1 24 3Z','M24 7A17 17 0 1 1 24 41A17 17 0 1 1 24 7Z'],
  4:['M24 3 46 41 2 41Z','M24 3 24 32 2 41M24 32 46 41'],
  6:['M6 6H42V42H6Z','M6 6 13 13H35L42 6M13 13V35L6 42M35 13V35L42 42M13 35H35'],
  8:['M24 2 45 24 24 46 3 24Z','M24 2 13 24 24 46 35 24 24 2M3 24H13M35 24H45'],
  10:['M24 2 44 14 46 29 24 46 2 29 4 14Z','M24 2 12 23 24 46 36 23 24 2M4 14 12 23 2 29M44 14 36 23 46 29'],
  12:['M24 2 39 7 46 22 42 37 29 46 13 43 3 30 4 14 15 5Z','M24 12 36 21 31 35 17 35 12 21Z M24 2V12M46 22 36 21M42 37 31 35M13 43 17 35M4 14 12 21'],
  20:['M24 2 44 13 46 34 24 46 2 34 4 13Z','M24 2 10 16 24 40 38 16 24 2M10 16H38M2 34 10 16M46 34 38 16M24 40V46M24 40 2 34M24 40 46 34'],
  100:['M24 2 42 8 47 24 42 40 24 46 6 40 1 24 6 8Z','M24 2 13 12 8 24 13 36 24 46 35 36 40 24 35 12 24 2M6 8 13 12M42 8 35 12M6 40 13 36M42 40 35 36']
};
let selected=[], proposal=[], current=null, admin=false, records=[], hasMore=false, historySeq=0, historyBusy=false, mainBusy=false, proposalBusy=false;
const detailID=location.pathname.match(/^\/dice\/([a-f0-9]{32})$/)?.[1];
function el(tag,cls,text){const e=document.createElement(tag);if(cls)e.className=cls;if(text!==undefined)e.textContent=text;return e;}
function svgEl(tag,attrs){const e=document.createElementNS('http://www.w3.org/2000/svg',tag);for(const [k,v] of Object.entries(attrs))e.setAttribute(k,v);return e;}
function die(sides,value,action){
 const d=el(action?'button':'span','die');if(action){d.type='button';d.addEventListener('click',action);d.setAttribute('aria-label',`d${sides}: ${value===undefined?'добавить':'убрать'}`);}
 const svg=svgEl('svg',{viewBox:'0 0 48 48','aria-hidden':'true'});const [shape,facet]=shapes[sides];svg.append(svgEl('path',{d:shape,class:'shape'}),svgEl('path',{d:facet,class:'facet'}));
 const text=svgEl('text',{x:24,y:sides===4?30:24});text.textContent=value??sides;svg.append(text);d.append(svg,el('span','die-caption',`d${sides}`));return d;
}
function message(id,text='',ok=false){const e=$(id);e.textContent=text;e.classList.toggle('ok',ok);}
async function api(path,method='GET',data){const opts={method,credentials:'same-origin',cache:'no-store',headers:{Accept:'application/json'}};if(method!=='GET'){opts.headers['X-Dice-Request']='1';opts.headers['Content-Type']='application/json';if(data!==undefined)opts.body=JSON.stringify(data);}
 const res=await fetch('/dice/api/'+path,opts);let body;try{body=await res.json();}catch{throw new Error('Сервер вернул неизвестный ответ');}if(!res.ok){const e=new Error(body.error||'Ошибка запроса');e.status=res.status;throw e;}return body;}
function copyURL(id){return new URL('/dice/'+id,location.origin).href;}
async function copy(text,id){try{if(!navigator.clipboard)throw Error();await navigator.clipboard.writeText(text);message(id,'Ссылка скопирована',true);}catch{message(id,'Скопируй ссылку вручную: '+text,true);}}
function dateText(value){if(!value)return '';const date=new Date(value);return new Intl.DateTimeFormat('ru-RU',{dateStyle:'medium',timeStyle:'medium'}).format(date);}
function renderPalette(id,add){const node=$(id);node.replaceChildren(...types.map(s=>{const d=die(s,undefined,()=>add(s));return d;}));}
function renderSelection(isProposal=false){const arr=isProposal?proposal:selected;const node=$(isProposal?'proposal-selected':'selected');node.replaceChildren();if(!arr.length)node.append(el('span','dice-muted','Пока ничего не выбрано'));arr.forEach((s,i)=>{const d=die(s,s,()=>{if(isProposal?proposalBusy:mainBusy)return;arr.splice(i,1);renderSelection(isProposal);});d.setAttribute('aria-label',`Убрать d${s}`);node.append(d);});if(!isProposal)$('count').textContent=arr.length;}
function add(s,p=false){if(p?proposalBusy:mainBusy)return;const arr=p?proposal:selected;const msg=p?'proposal-message':'main-message';if(arr.length>=100){message(msg,'Не больше 100 кубиков за один бросок');return;}arr.push(s);renderSelection(p);message(msg);}
function results(r,animate=false){const e=el('div','dice-results');r.dice.forEach((s,i)=>{const d=die(s,r.results?.[i]);if(animate)d.classList.add('dice-animate');e.append(d);});return e;}
function showResult(r,animate=false){const arena=$('arena');arena.replaceChildren();if(!r.results){arena.append(el('p','dice-muted','Бросок ещё не сделан. Нажми «Бросить».'));return;}arena.append(results(r,animate),el('p','dice-total','Сумма: '+r.results.reduce((a,b)=>a+b,0)));const a=el('a',null,'Открыть результат');a.href='/dice/'+r.id;if(!detailID)arena.append(a);}
function showDetail(r,animate=false){current=r;$('detail-title').textContent=r.title|| (r.proposed?'Предложенный бросок':'Бросок');$('detail-description').textContent=r.description;$('detail-meta').textContent=(r.proposed?'Предложенный бросок · ':'')+(r.rolled_at?dateText(r.rolled_at):'Создан '+dateText(r.created_at));$('detail-dice').replaceChildren(...r.dice.map(s=>die(s)));$('detail-actions').hidden=false;$('execute').hidden=!!r.rolled_at;showResult(r,animate);}
function historyEntry(r){const card=el('article','dice-history-entry');const time=el('time',null,dateText(r.rolled_at));time.dateTime=r.rolled_at;card.append(time);if(r.proposed)card.append(el('div','dice-proposed','Предложенный бросок'));if(r.title)card.append(el('h3',null,r.title));if(r.description)card.append(el('p',null,r.description));card.append(results(r));const actions=el('div','dice-entry-actions');const a=el('a',null,'Открыть');a.href='/dice/'+r.id;const cp=el('button','dice-secondary','Копировать ссылку');cp.type='button';cp.addEventListener('click',()=>copy(copyURL(r.id),'history-message'));actions.append(a,cp);if(admin){const del=el('button','dice-danger','Удалить');del.type='button';del.addEventListener('click',async()=>{if(!confirm('Удалить этот бросок из истории? Ссылка перестанет работать.'))return;del.disabled=true;try{await api('rolls/'+r.id,'DELETE');if(detailID===r.id){$('detail-actions').hidden=true;$('arena').replaceChildren(el('p','dice-muted','Бросок удалён'));}await refreshHistory();}catch(e){message('history-message',e.message);if(e.status===403)refreshHistory();}finally{del.disabled=false;}});actions.append(del);}card.append(actions);return card;}
function renderHistory(){const list=$('history-list');const pos=list.scrollTop;list.replaceChildren(...records.map(historyEntry));if(!records.length)list.append(el('p','dice-muted','Бросков пока нет.'));list.scrollTop=pos;$('more').hidden=!hasMore;$('lock').textContent=admin?'🔓':'🔒';$('lock').title=admin?'Закрыть доступ к удалению':'Открыть доступ к удалению';$('lock').setAttribute('aria-label',$('lock').title);}
async function refreshHistory(append=false){if(append&&historyBusy)return;const seq=++historySeq;historyBusy=true;const last=records.at(-1);try{const path='history'+(append&&last?'?'+new URLSearchParams({before:last.rolled_at,id:last.id}):'');const data=await api(path);if(seq!==historySeq)return;admin=data.admin;records=append?[...records,...data.rolls.filter(r=>!records.some(x=>x.id===r.id))]:data.rolls;hasMore=data.more;renderHistory();}catch(e){if(seq===historySeq)message('history-message',e.message);}finally{if(seq===historySeq)historyBusy=false;}}
function input(p=false){return {dice:[...(p?proposal:selected)],title:$(p?'proposal-title':'title').value,description:$(p?'proposal-description':'description').value};}
renderPalette('palette',s=>add(s));renderPalette('proposal-palette',s=>add(s,true));renderSelection();
$('clear').addEventListener('click',()=>{if(mainBusy)return;selected=[];renderSelection();message('main-message');});
$('roll').addEventListener('click',async()=>{if(mainBusy)return;if(!selected.length){message('main-message','ты не выбрал кубики, дурачок');return;}mainBusy=true;$('roll').disabled=true;message('main-message');try{const r=await api('roll','POST',input());showResult(r,true);await refreshHistory();}catch(e){message('main-message',e.message);}finally{mainBusy=false;$('roll').disabled=false;}});
$('execute').addEventListener('click',async()=>{if(!current||mainBusy)return;mainBusy=true;$('execute').disabled=true;message('main-message');try{showDetail(await api('rolls/'+current.id+'/execute','POST',{}),true);await refreshHistory();}catch(e){message('main-message',e.message);}finally{mainBusy=false;$('execute').disabled=false;}});
$('detail-copy').addEventListener('click',()=>copy(copyURL(detailID),'main-message'));
$('more').addEventListener('click',()=>refreshHistory(true));
$('propose').addEventListener('click',()=>{proposal=[];renderSelection(true);$('proposal-title').value='';$('proposal-description').value='';$('proposal-form').hidden=false;$('proposal-link').hidden=true;message('proposal-message');$('proposal-dialog').showModal();});
$('send-proposal').addEventListener('click',async()=>{if(proposalBusy)return;if(!proposal.length){message('proposal-message','ты не выбрал кубики, дурачок');return;}proposalBusy=true;$('send-proposal').disabled=true;message('proposal-message');try{const r=await api('propose','POST',input(true));$('proposal-url').value=copyURL(r.id);$('proposal-open').href='/dice/'+r.id;$('proposal-form').hidden=true;$('proposal-link').hidden=false;}catch(e){message('proposal-message',e.message);}finally{proposalBusy=false;$('send-proposal').disabled=false;}});
$('proposal-copy').addEventListener('click',()=>copy($('proposal-url').value,'proposal-message'));
for(const b of document.querySelectorAll('[data-close]'))b.addEventListener('click',()=>{if(b.dataset.close==='proposal-dialog'&&proposalBusy)return;$(b.dataset.close).close();});
$('proposal-dialog').addEventListener('cancel',e=>{if(proposalBusy)e.preventDefault();});
$('lock').addEventListener('click',async()=>{if(admin){try{await api('admin/logout','POST',{});await refreshHistory();}catch(e){message('history-message',e.message);}return;}$('password').value='';message('admin-message');$('admin-dialog').showModal();});
$('admin-form').addEventListener('submit',async e=>{e.preventDefault();const button=e.submitter;button.disabled=true;try{await api('admin/login','POST',{password:$('password').value});$('password').value='';$('admin-dialog').close();await refreshHistory();}catch(err){message('admin-message',err.message);}finally{button.disabled=false;}});
if(detailID){$('normal').hidden=true;$('composer').hidden=true;$('detail').hidden=false;api('rolls/'+detailID).then(r=>showDetail(r)).catch(e=>{message('main-message',e.message);$('arena').replaceChildren(el('p','dice-muted','Бросок недоступен'));});}
refreshHistory();setInterval(()=>{if(!document.hidden&&!historyBusy&&records.length<=50)refreshHistory();},12000);
})();
