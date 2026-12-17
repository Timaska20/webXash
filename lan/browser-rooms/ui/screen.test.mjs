import assert from 'node:assert/strict';
import {mountRoomsScreen} from './screen.mjs';

class Element {
  constructor(tag, doc) { this.tagName=tag; this.ownerDocument=doc; this.children=[]; this.events={}; this.className=''; this.textContent=''; this.value=''; this.disabled=false; this.hidden=false; }
  append(...children) { for (const c of children) { c.parent=this; this.children.push(c); } }
  replaceChildren(...children) { this.children=[]; this.append(...children); }
  setAttribute(k,v) { this[k]=v; }
  addEventListener(k,fn) { this.events[k]=fn; }
  click() { if (!this.disabled) return this.events.click?.(); }
  remove() { if(this.parent) this.parent.children=this.parent.children.filter(c=>c!==this); }
}
const doc={createElement(tag){return new Element(tag,this);},defaultView:{}};
const calls=[], id='b'.repeat(32), group='a'.repeat(32);
class FakeSession {
  constructor(o){calls.push(['construct',o.signalURL]);}
  static async list(url,code){calls.push(['list',url,code]);return [{room:id,name:'Игра',players:1,maxPlayers:4}];}
  async open(role,payload){calls.push(['open',role,payload]);return {};}
  close(){calls.push(['close']);}
}
const root=doc.createElement('main');
const screen=mountRoomsScreen(root,{signalURL:'wss://example.test/ws',Net:class{},Session:FakeSession});
assert.equal(calls.length,0);
const section=root.children[0], labels=section.children.filter(e=>e.tagName==='label');
labels[0].children[0].value=group; labels[1].children[0].value='Игрок'; labels[2].children[0].value='Вечер';
const controls=section.children.find(e=>e.className==='webxash-rooms-controls');
const status=section.children.find(e=>e.role==='status');
await controls.children[0].click();
assert.deepEqual(calls,[['list','wss://example.test/ws',group]]);
const list=section.children.find(e=>e.tagName==='ul');
await list.children[0].children[2].click();
assert.deepEqual(calls.slice(1),[['construct','wss://example.test/ws'],['open','guest',id]]);
assert.match(status.textContent,/ещё не проверено/);
await controls.children[2].click();
await controls.children[1].click();
assert.deepEqual(calls.slice(-2),[['construct','wss://example.test/ws'],['open','host',{group,name:'Вечер'}]]);
assert.match(status.textContent,/ещё не подключён/);
await controls.children[2].click();
screen.destroy(); assert.equal(root.children.length,0);
console.log('PASS integrated screen: explicit actions only, list mapping, host/guest/leave, honest states');
