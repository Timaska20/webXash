import assert from 'node:assert/strict';
import {mountRooms} from './rooms.mjs';

class Element {
  constructor(tag, doc) { this.tagName = tag; this.ownerDocument = doc; this.children = []; this.events = {}; this.className = ''; this.textContent = ''; this.value = ''; this.disabled = false; this.hidden = false; }
  append(...items) { for (const item of items) { item.parent = this; this.children.push(item); } }
  replaceChildren(...items) { this.children = []; this.append(...items); }
  setAttribute(name, value) { this[name] = value; }
  addEventListener(name, cb) { this.events[name] = cb; }
  click() { if (!this.disabled) return this.events.click?.(); }
  remove() { if (this.parent) this.parent.children = this.parent.children.filter(x => x !== this); }
}
let clipboard = '';
const doc = {
  defaultView: {
    crypto: {getRandomValues(bytes) { for (let i = 0; i < bytes.length; i++) bytes[i] = i; return bytes; }},
    navigator: {clipboard: {async writeText(s) { clipboard = s; }}},
  },
  createElement(tag) { return new Element(tag, this); },
};
const root = doc.createElement('main');
const calls = [];
let resolvePending;
const adapter = {
  async list(x) { calls.push(['list', x]); return [{id:'one', name:'<img src=x onerror=alert(1)>', players:1, maxPlayers:8}]; },
  async create(x) { calls.push(['create', x]); return new Promise(resolve => { resolvePending = resolve; }); },
  async join(x) { calls.push(['join', x]); },
  async leave() { calls.push(['leave']); },
};
const ui = mountRooms(root, adapter);
const section = root.children[0];
const [group, player, room] = section.children.filter(e => e.tagName === 'label').map(e => e.children[0]);
const [generate, copy] = section.children.find(e => e.className.includes('webxash-rooms-code-controls')).children;
const controls = section.children.find(e => e.className === 'webxash-rooms-controls');
const [refresh, create, leave] = controls.children;
const status = section.children.find(e => e.role === 'status');
const list = section.children.find(e => e.tagName === 'ul');

await refresh.click();
assert.equal(status.textContent, 'Введите код компании.');
assert.equal(calls.length, 0);
group.value = 'bad-code'; player.value = 'Игрок'; room.value = 'Вечер';
await refresh.click();
assert.equal(status.textContent, 'Код компании должен содержать 32 символа: цифры 0–9 и буквы a–f.');
assert.equal(calls.length, 0);
generate.click();
assert.equal(group.value, '000102030405060708090a0b0c0d0e0f');
await copy.click();
assert.equal(clipboard, group.value);
const code = group.value;
await refresh.click();
assert.deepEqual(calls[0], ['list', {group:code, player:'Игрок'}]);
assert.equal(list.children[0].children[0].textContent, '<img src=x onerror=alert(1)>');
assert.equal(list.children[0].children[0].children.length, 0);
await list.children[0].children[2].click();
assert.deepEqual(calls[1], ['join', {group:code, player:'Игрок', roomId:'one'}]);
assert.equal(leave.hidden, false);
assert.equal(create.disabled, true);
await leave.click();
assert.equal(leave.hidden, true);
const pending = create.click();
assert.equal(refresh.disabled, true);
refresh.click();
assert.equal(calls.filter(x => x[0] === 'list').length, 1);
resolvePending(); await pending;
assert.deepEqual(calls.at(-1), ['create', {group:code,player:'Игрок',name:'Вечер'}]);
assert.equal(leave.hidden, false);
ui.destroy();
assert.equal(root.children.length, 0);

const root2 = doc.createElement('main');
mountRooms(root2, {...adapter, async list() { throw new Error('PRIVATE NETWORK DETAIL'); }});
const sec2 = root2.children[0];
const labels2 = sec2.children.filter(e => e.tagName === 'label');
labels2[0].children[0].value = 'a'.repeat(32); labels2[1].children[0].value = 'y';
await sec2.children.find(e => e.className === 'webxash-rooms-controls').children[0].click();
assert(!sec2.children.find(e => e.role === 'status').textContent.includes('PRIVATE'));
console.log('PASS code generation, clipboard, strict validation, safe text, list/join, create/leave, busy state, cleanup and error privacy');
