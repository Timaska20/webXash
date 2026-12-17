import assert from 'node:assert/strict';
import {createRoomsAdapter} from './session-adapter.mjs';

const events = [];
class FakeSession {
  static async list(url, group) {
    events.push(['list', url, group]);
    return [{room:'b'.repeat(32),name:'Вечер',players:1,maxPlayers:4}];
  }
  constructor(options) { this.options = options; events.push(['new', options.signalURL]); }
  async open(role, data) {
    events.push(['open', role, data]);
    if (FakeSession.fail) throw new Error('cannot connect');
    if (FakeSession.stall) return await new Promise(() => {});
    return {type: role === 'host' ? 'created' : 'joined'};
  }
  close() { events.push(['close']); }
}
const code = 'a'.repeat(32), id = 'b'.repeat(32), url = 'wss://example.test/ws';
const sessions = [];
const adapter = createRoomsAdapter({signalURL:url,Net:class {},Session:FakeSession,onSession:(session, meta) => sessions.push([session,meta])});
assert.equal(events.length,0, 'constructing UI adapter must not connect');
assert.deepEqual(await adapter.list({group:code.toUpperCase()}), [{id,name:'Вечер',players:1,maxPlayers:4}]);
assert.deepEqual(events.shift(), ['list',url,code]);
const host = await adapter.create({group:code,player:'Alice',name:'Вечер'});
assert.deepEqual(events.splice(0), [['new',url],['open','host',{group:code,name:'Вечер'}]]);
assert.equal(adapter.getSession(),host);
assert.deepEqual(sessions[0],[host,{role:'host',player:'Alice'}]);
await assert.rejects(() => adapter.join({group:code,player:'Bob',roomId:id}),/already open/);
await adapter.leave();
assert.deepEqual(events.splice(0),[['close']]);
assert.equal(adapter.getSession(),null);
assert.deepEqual(sessions.at(-1),[null,{role:null}]);
const guest=await adapter.join({group:code,player:'Bob',roomId:id});
assert.deepEqual(events.splice(0),[['new',url],['open','guest',id]]);
assert.equal(adapter.getSession(),guest);
await adapter.leave(); events.length=0;
await assert.rejects(() => adapter.list({group:'weak'}),/invalid group/);
await assert.rejects(() => adapter.join({group:code,player:'Bob',roomId:'not-a-token'}),/invalid room/);
assert.equal(events.length,0);
FakeSession.fail=true;
await assert.rejects(() => adapter.create({group:code,player:'Alice',name:'Вечер'}),/cannot connect/);
assert.equal(adapter.getSession(),null);
assert.deepEqual(events.splice(-1),[['close']]);
FakeSession.fail=false; FakeSession.stall=true; events.length=0;
const timed = createRoomsAdapter({signalURL:'ws://127.0.0.1:1234/ws',Net:class{},Session:FakeSession,timeoutMs:20,onSession:()=>{throw new Error('must not run');}});
const inFlight = timed.create({group:code,player:'A',name:'R'});
await assert.rejects(() => timed.create({group:code,player:'A',name:'R'}),/pending/);
await assert.rejects(() => inFlight,/timeout/);
assert.equal(timed.getSession(),null);
assert(events.some(e => e[0]==='close'));
for (const signalURL of ['ws://example.com/ws','https://example.com','wss://user:password@example.com/ws','wss://example.com/ws?secret=x','wss://example.com/ws#secret']) {
  assert.throws(() => createRoomsAdapter({signalURL,Net:class{},Session:FakeSession}));
}
console.log('PASS no eager network, room list mapping, host/guest, cleanup, timeout, URL and input validation');
