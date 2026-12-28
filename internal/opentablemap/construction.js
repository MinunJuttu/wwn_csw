'use strict';

const buildLabels={room:'Прямоугольник',tiles:'Квадратная кисть',cave:'Круглая кисть',fill:'Заливка',erase:'Ластик',wall:'Стена',door:'Дверь',stairs:'Лестница'};
const materials=['Пустота','Камень','Земля','Дерево','Вода','Лава','Пропасть','Завал'];
const doorStates=[['closed','Закрыта'],['open','Открыта'],['locked','Заперта'],['broken','Взломана']];
const buildPrefs={material:1,tiles:1,cave:5,erase:1,remove:'floor',door:'normal',doorWidth:'cell',state:'closed',stairs:'down'};
const boardLayers={background:'Фон',architecture:'Архитектура',furniture:'Мебель',monsters:'Монстры',numbers:'Номера',notes:'Заметки'};
const hiddenLayers=new Set(),lockedLayers=new Set();
function boardLayer(o){
 return o.layer||({icon:'furniture',text:'numbers',hex:'architecture'}[o.kind]||'notes');
}
function canChangeLayer(k){return !hiddenLayers.has(k)&&!lockedLayers.has(k)}
function checkLayer(k){
 if(canChangeLayer(k))return true;
 status('Слой «'+boardLayers[k]+'» скрыт или заблокирован. Откройте «Слои».','error');return false;
}
function boardLayerMenu(){
 const box=$('board-layers');
 box.hidden=!currentDungeon;$('layer-options').hidden=!!currentDungeon;
 if(!currentDungeon)return;
 $('layers-count').textContent=(Object.keys(boardLayers).length-hiddenLayers.size)+'/6';
 if(!box.children.length){
  for(const [key,name] of Object.entries(boardLayers)){
   const row=node('div',box,'board-layer');
   for(const [set,label] of [[hiddenLayers,name],[lockedLayers,'Блок.']]){
    const l=node('label',row,'layer-choice'),input=node('input',l);
    input.type='checkbox';input.id=(set===hiddenLayers?'show-':'lock-')+key;
    input.setAttribute('aria-label',set===hiddenLayers?name:'Заблокировать '+name);
    node('span',l,'',label);
    input.onchange=()=>{
     if(gesture){boardLayerMenu();return}
     if(input.checked===(set===lockedLayers))set.add(key);else set.delete(key);
     clearSelection();cancelAlignment();$('tip').hidden=true;redraw();
    };
   }
  }
 }
 for(const key in boardLayers){
  $('show-'+key).checked=!hiddenLayers.has(key);
  $('lock-'+key).checked=lockedLayers.has(key);
 }
}
function texturePicker(parent,key,title,folder){
 const paths=assets.dungeons.filter(path=>path.startsWith('dungeons/'+folder+'/'));
 if(!paths.length)return;
 const box=node('details',parent,'texture-picker');
 const summary=node('summary',box),current=node('img',summary),text=node('span',summary);
 current.alt='';
 function refresh(){
  const path=buildPrefs[key];
  current.hidden=!path;
  if(path)current.src=assetPreview(path);
  text.textContent=title+' · '+(path?assetName(path):'Обычная');
 }
 function pick(path){
  buildPrefs[key]=path;refresh();box.open=false;
 }
 refresh();
 const reset=button('Обычная · без текстуры',()=>pick(''),box);
 const groups=[...new Set(paths.map(p=>p.split('/').slice(2,-1).join('/')))].sort();
 let group=buildPrefs[key]?.split('/').slice(2,-1).join('/')||groups[0];
 if(groups.length>1)select('Группа',groups.map(v=>[v,v]),v=>{group=v;draw()},box).value=group;
 const grid=node('div',box,'icon-grid '+folder);
 function draw(){
  grid.replaceChildren();
  reset.classList.toggle('active',!buildPrefs[key]);
  for(const path of paths){
   if(path.split('/').slice(2,-1).join('/')!==group)continue;
   const b=button('',()=>pick(path),grid);
   b.className='icon-tile';b.classList.toggle('active',path===buildPrefs[key]);
   const img=node('img',b);img.loading='lazy';img.alt='';img.src=assetPreview(path);
   node('span',b,'',assetName(path));
  }
 }
 box.ontoggle=()=>{if(box.open)draw()};
}

// Store texture pairs once per block. Old blocks have no palette.
function finishBlock(block){
 block.cells=block.cells.join('');
 const used=[...new Set(Object.values(block.styles))];
 if(!used.length){delete block.styles;delete block.palette;return}
 block.palette=used.map(i=>block.palette[i]);
 for(const k in block.styles)block.styles[k]=used.indexOf(block.styles[k]);
}
function styleAt(parts,x,y){
 const block=parts.get(blockID(x,y));
 return block?.palette?.[block.styles?.[cellIndex(x,y)]]||null;
}
function brushStyle(prefs){
 return prefs?.floorTexture||prefs?.wallTexture?[prefs.floorTexture||'',prefs.wallTexture||'']:null;
}
function sameStyle(a,b){return a?.[0]===b?.[0]&&a?.[1]===b?.[1]}
function constructionTools(){
 const buttons=node('div',sectionBox('Строительство'),'build-buttons');
 for(const [key,label] of Object.entries(buildLabels)){
  const b=button(label,()=>activateTool(tool===key?'select':key),buttons);
  b.classList.toggle('active',tool===key);b.setAttribute('aria-pressed',String(tool===key));
 }
 if(!Object.hasOwn(buildLabels,tool))return;
 const p=sectionBox(buildLabels[tool],'build-options',$('inspector'));
 if(['room','tiles','cave','fill'].includes(tool)){
  select('Материал',materials.slice(1).map((text,i)=>[i+1,text]),v=>buildPrefs.material=+v,p).value=buildPrefs.material;
  texturePicker(p,'floorTexture','Текстура пола','floors');
  texturePicker(p,'wallTexture','Текстура стен по краю','walls');
 }
 if(tool==='wall')texturePicker(p,'wallTexture','Текстура стены','walls');
 function choice(key,label,values){
  select(label,values,v=>{buildPrefs[key]=v;tools()},p).value=buildPrefs[key];
 }
 if(tool==='erase')choice('remove','Стирать',[['floor','Только пол'],['edge','Ручные стены и двери'],['stairs','Лестницы']]);
 if(tool==='door'){
  const span=tenFootSpan(gridSettings());
  if(!span)buildPrefs.doorWidth='cell';
  const width=select('Ширина двери',[['cell','1 клетка'],['wide','10 футов']],v=>buildPrefs.doorWidth=v,p);
  width.value=buildPrefs.doorWidth;width.options[1].disabled=!span;
  if(!span)node('p',p,'muted','Для двери в 10 футов нужен масштаб, при котором она занимает целое число клеток. Например, 5 футов на клетку.');
  choice('door','Тип двери',[['normal','Обычная'],['secret','Потайная']]);
  choice('state','Состояние',doorStates);
 }
 if(tool==='stairs')choice('stairs','Направление',[['down','Вниз'],['up','Вверх']]);
 if(['cave','tiles'].includes(tool)||tool==='erase'&&buildPrefs.remove==='floor'){
  const size=field(tool==='cave'?'Диаметр, клеток':'Ширина, клеток','number',buildPrefs[tool],v=>{
   size.value=buildPrefs[tool]=Math.max(1,Math.min(25,Math.round(Number(v)||1)));
  },p);size.max=25;
 }
 const hints={room:'Потяните от угла до угла.',wall:'Потяните вдоль ребра клетки.',door:'Нажмите на первое ребро. Дверь продолжится вправо или вниз. Потяните в обратную сторону, чтобы изменить направление.',fill:'Нажмите на область с одинаковым материалом и текстурами. Стены и двери ограничивают заливку.',erase:'Описания комнат сохраняются.',stairs:'Нажмите на клетку.'};
 node('p',p,'muted',hints[tool]||'Проведите по клеткам. Один мазок отменяется целиком.');
}

// Each 16 × 16 block is an independent geometry record. Preview edits never
// mutate the saved records, so cancellation and undo cover the entire gesture.
const blockSize=16;
function blockID(x,y){return 'tiles:'+Math.floor(x/blockSize)+':'+Math.floor(y/blockSize)}
function cellIndex(x,y){return (y&15)*16+(x&15)}
function materialAt(parts,x,y){return Number(parts.get(blockID(x,y))?.cells[cellIndex(x,y)]||0)}
function edgeID(x,y,axis){return axis+':'+x+':'+y}
function stairID(x,y){return 'stairs:'+x+':'+y}
function tenFootSpan(grid){
 const cells=(grid.unit==='m'?3.048:10)/grid.scale;
 return Math.abs(cells-Math.round(cells))<1e-6?Math.round(cells):0;
}
// Each occupied edge remains a barrier for fills and automatic wall outlines.
function doorRun(parts,door){
 if(!door.doorGroup)return [door];
 const dx=Number(door.axis==='h'),dy=1-dx;
 const at=i=>parts.get(edgeID(door.x+i*dx,door.y+i*dy,door.axis));
 const same=i=>at(i)?.doorGroup===door.doorGroup;
 let i=0;
 while(same(i-1))i--;
 const run=[];
 for(;same(i);i++)run.push(at(i));
 return run;
}
function clearEdge(parts,key){
 const old=parts.get(key);
 if(old?.kind==='door'&&old.doorGroup){
  for(const part of doorRun(parts,old))parts.delete(part.id);
 }else parts.delete(key);
}
function placeDoor(g,q){
 const {start:s,prefs:f,grid}=g,h=s.axis==='h';
 const span=f.doorWidth==='wide'?tenFootSpan(grid):1;
 const start=h?s.ex:s.ey,offset=h?grid.x:grid.y,limit=h?W:H;
 const first=Math.ceil(-offset/grid.step),last=Math.floor((limit-offset)/grid.step)-span;
 if(!span||span>1&&(last<first||start<first||start>=last+span)){
  status('На этом ребре не хватает места для двери шириной 10 футов.','error');return;
 }
 const reverse=(h?q.x:q.y)<start;
 const origin=span===1?start:Math.max(first,Math.min(last,start-(reverse?span-1:0)));
 if(span>1)g.doorGroup??=id();
 for(let i=0;i<span;i++){
  const x=h?origin+i:s.ex,y=h?s.ey:origin+i,key=edgeID(x,y,s.axis);
  clearEdge(g.parts,key);
  const door={id:key,kind:'door',x,y,axis:s.axis,type:f.door,state:f.state};
  if(span>1)door.doorGroup=g.doorGroup;
  g.parts.set(key,door);
 }
}
function borderAt(parts,x,y,axis){
 const manual=parts.get(edgeID(x,y,axis));
 if(manual)return manual.kind;
 const a=materialAt(parts,x,y),b=materialAt(parts,x-(axis==='v'),y-(axis==='h'));
 return !!a!==!!b?'wall':null;
}
function gridPoint([x,y],grid){
 const u=(x-grid.x)/grid.step,v=(y-grid.y)/grid.step;
 const i=Math.floor(u),j=Math.floor(v);
 const axis=Math.abs(u-Math.round(u))<Math.abs(v-Math.round(v))?'v':'h';
 return {x:i,y:j,axis,ex:axis==='v'?Math.round(u):i,ey:axis==='h'?Math.round(v):j};
}
function beginBuild(e,p){
 if(gesture||!checkLayer('architecture'))return;
 const grid=gridSettings();
 if(!Number.isFinite(grid.step)||grid.step<2||Math.ceil(W/grid.step)*Math.ceil(H/grid.step)>40000){
  status('Увеличьте шаг сетки. Для строительства доступно до 40 000 клеток.','error');return;
 }
 if(p[0]<0||p[1]<0||p[0]>=W||p[1]>=H)return;
 const start=gridPoint(p,grid);
 gesture={kind:'build',pointer:e.pointerId,grid,start,last:start,tool,prefs:{...buildPrefs},
  base:new Map(currentDungeon.geometry.map(o=>[o.id,o])),dirty:new Set()};
 gesture.parts=new Map(gesture.base);
 svg.setPointerCapture(e.pointerId);moveBuild(p);
}
function inBoard(g,x,y){
 const {step,x:ox,y:oy}=g.grid;
 return ox+x*step<W&&oy+y*step<H&&ox+(x+1)*step>0&&oy+(y+1)*step>0;
}
function paintCell(g,x,y,value,style=value?brushStyle(g.prefs):null){
 if(!inBoard(g,x,y)||materialAt(g.parts,x,y)===value&&sameStyle(styleAt(g.parts,x,y),style))return;
 const id=blockID(x,y);
 if(!g.dirty.has(id)){
  const old=g.parts.get(id),cells=old?.cells||'0'.repeat(256);
  g.parts.set(id,{id,kind:'tiles',x:x-(x&15),y:y-(y&15),cells:[...cells],styles:{...old?.styles},palette:[...(old?.palette||[])]});
  g.dirty.add(id);
 }
 const part=g.parts.get(id),index=cellIndex(x,y);
 part.cells[index]=String(value);
 if(style){
  const i=part.palette.findIndex(entry=>sameStyle(entry,style));
  part.styles[index]=i<0?part.palette.push(style)-1:i;
 }else delete part.styles[index];
 previewBlocks.delete(part);
}
function stamp(g,x,y){
 const n=g.prefs[g.tool],lo=-Math.floor(n/2);
 for(let j=lo;j<lo+n;j++)for(let i=lo;i<lo+n;i++){
  const center=lo+(n-1)/2;
  if(g.tool==='cave'&&Math.hypot(i-center,j-center)>n/2)continue;
  paintCell(g,x+i,y+j,g.tool==='erase'?0:g.prefs.material);
 }
}
function flood(g){
 const {x,y}=g.start,old=materialAt(g.parts,x,y),next=g.prefs.material;
 const style=styleAt(g.parts,x,y);
 if(next===old&&sameStyle(style,brushStyle(g.prefs)))return;
 const queue=[[x,y]];
 while(queue.length){
  const [a,b]=queue.pop();
  if(!inBoard(g,a,b)||materialAt(g.parts,a,b)!==old||!sameStyle(styleAt(g.parts,a,b),style))continue;
  paintCell(g,a,b,next);
  for(const [dx,dy] of [[1,0],[-1,0],[0,1],[0,-1]]){
   const key=edgeID(a+Math.max(0,dx),b+Math.max(0,dy),dx?'v':'h');
   if(!g.parts.has(key))queue.push([a+dx,b+dy]);
  }
 }
}
function moveBuild(p){
 const g=gesture,{start:s,tool:k,prefs:f}=g;
 const q=gridPoint([Math.max(0,Math.min(W-.0001,p[0])),Math.max(0,Math.min(H-.0001,p[1]))],g.grid);
 if(k==='room'||k==='wall'||k==='door'){
  g.parts=new Map(g.base);g.dirty.clear();
 }
 if(k==='room'){
  for(let y=Math.min(s.y,q.y);y<=Math.max(s.y,q.y);y++)
   for(let x=Math.min(s.x,q.x);x<=Math.max(s.x,q.x);x++)paintCell(g,x,y,f.material);
 }else if(k==='door'){
  placeDoor(g,q);
 }else if(k==='wall'||k==='erase'&&f.remove==='edge'){
  const end=s.axis==='h'?q.x-s.ex:q.y-s.ey;
  for(let i=0;i<=Math.abs(end);i++){
   const x=s.ex+(s.axis==='h'?i*Math.sign(end):0),y=s.ey+(s.axis==='v'?i*Math.sign(end):0);
   const id=edgeID(x,y,s.axis);
   if(k==='erase')clearEdge(g.parts,id);
   else if(g.parts.get(id)?.kind!=='door'){
    const part={id,kind:k,x,y,axis:s.axis};
    if(k==='wall'&&f.wallTexture)part.texture=f.wallTexture;
    g.parts.set(id,part);
   }
  }
 }else if(k==='stairs'||k==='erase'&&f.remove==='stairs'){
  const id=stairID(q.x,q.y);
  if(k==='erase')g.parts.delete(id);
  else g.parts.set(id,{id,kind:'stairs',x:q.x,y:q.y,direction:f.stairs});
 }else if(k==='fill'){
  if(!g.filled)flood(g);g.filled=true;
 }else{
  const dx=q.x-g.last.x,dy=q.y-g.last.y,n=Math.max(1,Math.abs(dx),Math.abs(dy));
  for(let i=0;i<=n;i++)stamp(g,g.last.x+Math.round(dx*i/n),g.last.y+Math.round(dy*i/n));
 }
 g.last=q;drawFloor();
}
function finishBuild(cancel=false){
 const g=gesture;gesture=null;
 if(!cancel&&canChangeLayer('architecture')){
  for(const id of g.dirty){
   const block=g.parts.get(id);finishBlock(block);
   if(!/[1-7]/.test(block.cells))g.parts.delete(id);
  }
  currentDungeon.geometry=[...g.parts.values()];save();
 }
 drawFloor();updateHistoryButtons();
}

const swatches=new Map();
function materialTile(n){
 if(swatches.has(n))return swatches.get(n);
 const tile=document.createElement('canvas');tile.width=tile.height=64;
 const c=tile.getContext('2d');
 c.fillStyle=['','#fff','#eceae5','#faf9f6','#efefef','#ddd','#191919','#f2f1ef'][n];
 c.fillRect(0,0,64,64);c.strokeStyle='#777';c.lineWidth=1.6;
 c.beginPath();
 if(n===1){
  c.moveTo(6,23);c.lineTo(9,20);c.lineTo(14,20);c.moveTo(45,50);c.lineTo(51,48);
 }else if(n===2){
  for(let i=1;i<=26;i++){const x=i*31%63,y=i*i*7%61;c.moveTo(x,y);c.lineTo(x+2,y)}
 }else if(n===3){
  for(let i=0;i<64;i+=16){c.moveTo(0,i);c.lineTo(64,i);c.moveTo(i+6,i);c.lineTo(i+6,i+16);c.moveTo(22,i+7);c.lineTo(46,i+6)}
 }else if(n===4){
  for(let y=10;y<64;y+=22)for(let x=0;x<64;x+=32){
   c.moveTo(x,y);c.bezierCurveTo(x+16,y-14,x+16,y+14,x+32,y);
  }
 }else if(n===5){
  c.strokeStyle='#292929';c.lineWidth=3;
  for(let y=9;y<64;y+=22){c.moveTo(0,y);for(let x=8;x<=64;x+=8)c.lineTo(x,y+(x%16?7:0))}
 }else if(n===7){
  for(const [x,y,a] of [[15,18,11],[48,11,7],[37,32,12],[12,51,6],[51,51,9]]){
   c.moveTo(x-a,y);c.lineTo(x,y-a);c.lineTo(x+a,y+3);c.lineTo(x-3,y+a);c.closePath();
  }
 }
 c.stroke();swatches.set(n,tile);return tile;
}
// At overview scale a full 200 × 200 map would issue 40,000 drawImage
// calls. Cache solid runs and candidate outlines per immutable block instead.
const previewBlocks=new WeakMap();
const previewColors=['','#fff','#dedbd7','#e8e5de','#c5c5c5','#858585','#191919','#aaa'];
function previewBlock(part){
 if(previewBlocks.has(part))return previewBlocks.get(part);
 const fills=[],borders=[],textures=new Map();
 for(let j=0;j<16;j++){
  const y=part.y+j;
  for(let i=0;i<16;i++){
   const k=j*16+i,n=Number(part.cells[k]),x=part.x+i;
   if(!n||n>7)continue;
   const path=part.palette?.[part.styles?.[k]]?.[0];
   if(path){
    if(!textures.has(path))textures.set(path,new Path2D());
    textures.get(path).rect(x,y,1,1);
   }
   if(!i||part.cells[k-1]!==part.cells[k]){
    let width=1;
    while(i+width<16&&part.cells[k+width]===part.cells[k])width++;
    (fills[n]??=new Path2D()).rect(x,y,width,1);
   }
   if(!j||part.cells[k-16]==='0')borders.push([x,y,'h']);
   if(!i||part.cells[k-1]==='0')borders.push([x,y,'v']);
   if(j===15||part.cells[k+16]==='0')borders.push([x,y+1,'h']);
   if(i===15||part.cells[k+1]==='0')borders.push([x+1,y,'v']);
  }
 }
 const result={fills,borders,textures};previewBlocks.set(part,result);return result;
}
const textureImages=new Map();
function textureImage(path,kind){
 if(typeof path!=='string'||!path.startsWith('dungeons/'+kind+'/')||!assets.versions[path])return null;
 let image=textureImages.get(path);
 if(!image){
  image=new Image();
  image.onload=()=>{image.onload=null;drawFloor()};
  textureImages.set(path,image);
  image.src=url(path);
 }
 return image.complete&&image.naturalWidth?image:null;
}
function texturePattern(c,image,width){
 const pattern=c.createPattern(image,'repeat');
 pattern.setTransform(new DOMMatrix().scale(width/image.naturalWidth));
 return pattern;
}
function drawConstruction(c,grid,l,t,r,b){
 const s=grid.step;
 if(!Number.isFinite(s)||s<2)return;
 const parts=gesture?.kind==='build'?gesture.parts:new Map(currentDungeon.geometry.map(o=>[o.id,o]));
 const left=Math.floor((l-grid.x)/s)-1,right=Math.ceil((r-grid.x)/s);
 const top=Math.floor((t-grid.y)/s)-1,bottom=Math.ceil((b-grid.y)/s);
 c.save();c.translate(grid.x,grid.y);c.scale(s,s);
 const edges=new Path2D(),px=s*zoom;
 const walls=[],patterns=new Map();
 function segment(x,y,axis,path){
  const image=textureImage(path,'walls');
  if(image){
   walls.push([image,x,y,axis]);
   return;
  }
  edges.moveTo(x,y);edges.lineTo(x+(axis==='h'),y+(axis==='v'));
 }
 const symbols=[],drawnDoors=new Set();
 for(const item of parts.values()){
  if(item.kind==='tiles'){
   const x0=Math.max(left,item.x),x1=Math.min(right,item.x+15);
   const y0=Math.max(top,item.y),y1=Math.min(bottom,item.y+15);
   if(x0>x1||y0>y1)continue;
   const {fills,borders,textures}=previewBlock(item);
   for(const [x,y,axis] of borders){
    if(!parts.has(edgeID(x,y,axis))&&borderAt(parts,x,y,axis)==='wall'){
     const style=styleAt(parts,x,y)||styleAt(parts,x-(axis==='v'),y-(axis==='h'));
     segment(x,y,axis,style?.[1]);
    }
   }
   if(px<12){
    fills.forEach((path,n)=>{c.fillStyle=previewColors[n];c.fill(path)});
   }else for(let y=y0;y<=y1;y++)for(let x=x0;x<=x1;x++){
    const n=Number(item.cells[cellIndex(x,y)]);
    if(!n||n>7)continue;
    c.drawImage(materialTile(n),x,y,1,1);
   }
   for(const [path,shape] of textures){
    const image=textureImage(path,'floors');
    if(!image)continue;
    if(!patterns.has(image))patterns.set(image,texturePattern(c,image,4));
    c.fillStyle=patterns.get(image);c.fill(shape);
   }
  }else if(item.x>=left&&item.x<=right&&item.y>=top&&item.y<=bottom){
   if(item.kind==='wall'&&item.axis)segment(item.x,item.y,item.axis,item.texture);
   else if(item.kind==='door'&&!drawnDoors.has(item.id)){
    const run=doorRun(parts,item);
    for(const edge of run)drawnDoors.add(edge.id);
    symbols.push({...run[0],span:run.length});
   }else if(item.kind==='stairs')symbols.push(item);
  }
 }
 c.strokeStyle='#171715';c.lineCap='square';c.lineWidth=Math.max(.105,1.5/px);c.stroke(edges);
 for(const [image,x,y,axis] of walls){
  c.save();c.translate(x,y);
  if(axis==='v')c.rotate(Math.PI/2);
  const width=image.naturalWidth/4,height=image.naturalHeight/width;
  const offset=(((axis==='v'?y:x)%4)+4)%4;
  c.drawImage(image,offset*width,0,width,image.naturalHeight,0,-height/2,1,height);
  c.restore();
 }
 for(const item of symbols){
  c.save();c.translate(item.x,item.y);c.lineWidth=.055;c.fillStyle='#fff';
  if(item.kind==='stairs'){
   if(item.direction==='up'){c.translate(1,1);c.rotate(Math.PI)}
   c.fillRect(.04,.04,.92,.92);c.beginPath();
   for(let i=0;i<6;i++){c.moveTo(.1+i*.054,.14+i*.14);c.lineTo(.9-i*.054,.14+i*.14)}
   c.stroke();
  }else{
   if(item.axis==='v')c.rotate(Math.PI/2);
   const width=item.span;
   c.fillRect(0,-.18,width,.36);c.beginPath();c.moveTo(0,0);c.lineTo(.15,0);c.moveTo(width-.15,0);c.lineTo(width,0);c.stroke();
   if(item.state==='open'){
    c.strokeRect(.14,0,.1,.65);
    if(width>1)c.strokeRect(width-.24,0,.1,.65);
   }else if(item.state==='broken'){
    c.beginPath();c.moveTo(.15,0);c.lineTo(width/2-.08,.14);c.moveTo(width/2+.08,-.14);c.lineTo(width-.15,0);c.stroke();
   }else{
    c.strokeRect(.15,-.15,width-.3,.3);
    if(width>1&&item.type!=='secret'&&item.state!=='locked'){
     c.beginPath();c.moveTo(width/2,-.15);c.lineTo(width/2,.15);c.stroke();
    }
   }
   if(item.type==='secret'||item.state==='locked'){
    c.fillStyle='#111';c.font='bold 0.42px sans-serif';c.textAlign='center';c.textBaseline='middle';
    c.translate(width/2,0);
    if(item.axis==='v')c.rotate(-Math.PI/2);
    c.fillText(item.type==='secret'?'S':'×',0,0);
   }
  }
  c.restore();
 }
 c.restore();
}
