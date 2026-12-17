import assert from 'node:assert/strict';
import {mountRooms} from './webXash/rooms.mjs';
class El {
  constructor(tag,doc){this.tagName=tag;this.ownerDocument=doc;this.children=[];this.events={};this.className='';this.textContent='';this.value='';this.disabled=false;this.hidden=false;}
  append(...x){for(const v of x){v.parent=this;this.children.push(v);}}
  replaceChildren(...x){this.children=[];this.append(...x);}
  setAttribute(k,v){this[k]=v;}
  addEventListener(k,v){this.events[k]=v;}
  click(){if(!this.disabled)return this.events.click?.();}
  remove(){if(this.parent)this.parent.children=this.parent.children.filter(x=>x!==this);}
}
const handlers={};
const doc={createElement(t){return new El(t,this);},defaultView:{addEventListener(type,fn){handlers[type]=fn;},removeEventListener(type){delete handlers[type];}}};
const root=doc.createElement('div'), calls=[];
const ui=mountRooms(root,{
  async list(){calls.push(['list']);return [{id:'b'.repeat(32),name:'<img onerror=x>',players:1,maxPlayers:4}];},
  async create(x){calls.push(['create',x]);},async join(x){calls.push(['join',x]);},async leave(){calls.push(['leave']);},
});
const sec=root.children[0],labels=sec.children.filter(x=>x.tagName==='label'), [player,room]=labels.map(x=>x.children[0]);
assert.equal(labels.length,2,'no company code fields');
assert.match(sec.children[1].textContent,/локальной сети/);
const [refresh,create,leave]=sec.children.find(x=>x.className==='webxash-rooms-controls').children;
await new Promise(resolve=>setTimeout(resolve,0));
assert.deepEqual(calls,[['list']],'initial list request must not require a nickname');
await refresh.click();assert.deepEqual(calls,[['list'],['list']]);
const list=sec.children.find(x=>x.tagName==='ul');
assert.equal(list.children[0].children[0].textContent,'<img onerror=x>');
player.value='Guest';await list.children[0].children[2].click();
assert.deepEqual(calls.at(-1),['join',{player:'Guest',roomId:'b'.repeat(32)}]);
await leave.click();
room.value='д'.repeat(64);await create.click();
assert.deepEqual(calls.at(-1),['create',{player:'Guest',name:'д'.repeat(64)}]);
await leave.click();
room.value='д'.repeat(65);const n=calls.length;await create.click();assert.equal(calls.length,n);
assert.match(sec.children.find(x=>x.role==='status').textContent,/слишком длинное/);
ui.destroy();assert.equal(root.children.length,0);
const offline=doc.createElement('div');mountRooms(offline,{async list(){throw new Error('unavailable')},async create(){},async join(){},async leave(){}});
await new Promise(resolve=>setTimeout(resolve,0));
assert.match(offline.children[0].children.find(x=>x.role==='status').textContent,/Обычную игру можно запустить/);
assert.match(offline.children[0].children.find(x=>x.role==='status').textContent,/Чтобы изменить адрес, обновите страницу/);
let resolveCreate;
const raceRoot=doc.createElement('div');mountRooms(raceRoot,{async list(){return [];},async create(){return new Promise(resolve=>{resolveCreate=resolve;});},async join(){},async leave(){}});
await new Promise(resolve=>setTimeout(resolve,0));
const race=raceRoot.children[0], [racePlayer,raceName]=race.children.filter(x=>x.tagName==='label').map(x=>x.children[0]);
racePlayer.value='Guest';raceName.value='Room';
const [raceRefresh,raceCreate]=race.children.find(x=>x.className==='webxash-rooms-controls').children;
const pending=raceCreate.click();handlers['webxash-room-lost']();resolveCreate();await pending;
assert(raceCreate.disabled&&raceRefresh.disabled,'room loss must block new actions until reload');
assert.match(race.children.find(x=>x.role==='status').textContent,/Обновите страницу/);
console.log('PASS public list, refresh, offline state, safe names, Unicode, room actions and fail-closed loss race');
