import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import {createRoomBridge} from './webXash/room-bridge.mjs';
import {appendRoomLaunchArgs} from './webXash/room-launch.mjs';

const events=[], room='b'.repeat(32), classes=new Set(), target={
  document:{body:{classList:{add:x=>classes.add(x),remove:x=>classes.delete(x)}}},
  Event:class{constructor(type){this.type=type;}},dispatchEvent:e=>events.push(['event',e.type]),
};
class FakeSession {
  constructor(o){this.options=o;events.push(['new']);FakeSession.last=this;}
  static async list(url,g){events.push(['list',url,g]);return [{room,name:'Test',players:1,maxPlayers:4}];}
  async open(role,payload){this.role=role;events.push(['open',role,payload]);}
  close(){events.push(['close']);}
}
const bridge = createRoomBridge({signalURL:'ws://192.168.1.10:27100/ws',Net:class{},Session:FakeSession,target,timeoutMs:1000});
assert.equal(events.length,0,'must not signal before user action');
assert.equal((await bridge.list())[0].id,room);
assert.deepEqual(events[0],['list','ws://192.168.1.10:27100/ws',undefined]);
await assert.rejects(()=>bridge.create({name:'test',player:'bad name'}),/Имя игрока/);
assert.equal(events.length,1);
const host=await bridge.create({name:'test',player:'Host'});
assert.deepEqual(events.at(-1),['open','host',{name:'test'}]);
assert.equal(target.__roomSession,host);
assert(classes.has('webxash-room-active'));
FakeSession.last.options.onState('peer-closed');
assert.equal(target.__roomSession,host,'a single departing guest must not end the host');
assert.deepEqual(appendRoomLaunchArgs({selectedGame:{name:'Counter-Strike'}},[],host,'Host'),['+name','Host','+maxplayers','4','+map','de_dust2']);
assert.throws(()=>appendRoomLaunchArgs({selectedGame:{name:'Half-Life'}},[],host,'Host'),/Counter-Strike/);
assert.throws(()=>appendRoomLaunchArgs({selectedGame:{name:'Counter-Strike'},launchOptions:'+connect xyz'},[],host,'Host'),/Launch Options/);
const previous={selectedGame:{name:'Counter-Strike'},launchOptions:'+connect 127.0.0.1:8080'};
assert.deepEqual(appendRoomLaunchArgs(previous,['-game','cstrike','+connect','127.0.0.1:8080'],host,'Host'),['-game','cstrike','+name','Host','+maxplayers','4','+map','de_dust2']);
assert.equal(previous.launchOptions,'+connect 127.0.0.1:8080','saved preference must not change');
assert.throws(()=>appendRoomLaunchArgs(previous,[],host,'Host'),/безопасно/);
assert.throws(()=>appendRoomLaunchArgs({selectedGame:{name:'Counter-Strike'},launchOptions:'+connect 127.0.0.1:8080 +quit'},[],host,'Host'),/Launch Options/);
await bridge.leave(); assert.equal(target.__roomSession,null);
let guestReady=false;
const task=bridge.join({roomId:room,player:'Guest'}).then(v=>{guestReady=true;return v;});
await new Promise(resolve=>setTimeout(resolve,5));
assert.equal(guestReady,false,'guest must wait for open data channel');
assert.equal(target.__roomSession,null);
FakeSession.last.options.onState('peer-open','10.253.0.1');
const guest=await task;
assert.equal(target.__roomSession,guest);
assert.deepEqual(appendRoomLaunchArgs({selectedGame:{name:'Counter-Strike'}},[],guest,'Guest'),['+name','Guest','+connect','10.253.0.1:27015']);
FakeSession.last.options.onState('peer-closed');
assert.equal(target.__roomSession,null);
assert.equal(classes.has('webxash-room-active'),false);
assert.deepEqual(events.at(-1),['event','webxash-room-lost']);
await bridge.leave();
const failed=bridge.join({roomId:room,player:'Guest'});
await new Promise(resolve=>setTimeout(resolve,5));
FakeSession.last.options.onState('peer-failed');
await assert.rejects(()=>failed,/unavailable/);
assert.equal(target.__roomSession,null);
assert.deepEqual(appendRoomLaunchArgs({selectedGame:{name:'Half-Life'}},['base'],null,null),['base']);
const pageRoot = process.env.ROOMS_SITE_ROOT ? pathToFileURL(path.resolve(process.env.ROOMS_SITE_ROOT) + path.sep) : new URL('./webXash/', import.meta.url);
const html=fs.readFileSync(new URL('index.html',pageRoot),'utf8');
const match=html.match(/index-room-[0-9a-f]{12}\.js/);assert(match,'hash-named integrated bundle required');
const bundle=fs.readFileSync(new URL(`assets/${match[0]}`,pageRoot),'utf8');
assert(bundle.includes('if(!window.__roomSession&&t.multiplayerIP'));
assert(bundle.includes('window.__roomSession.attachXash(r),await r.init()'));
assert(bundle.includes('window.__roomSession&&window.__roomBuildArgs(t,s)'));
console.log('PASS no eager signaling; list, host/guest, guest peer-open wait, failure cleanup, launch args and pre-init hook');
