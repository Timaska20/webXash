import assert from 'node:assert/strict';
import {RoomSession} from './room-session.mjs';
class Channel {
 constructor(){this.readyState='open';this.bufferedAmount=0;this.handlers={};this.closed=false;}
 addEventListener(t,f){(this.handlers[t]??=[]).push(f)}
 close(){this.closed=true;this.readyState='closed';this.onclose?.()}
 send(){}
}
class PC {
 constructor(){this.localDescription=null;this.remoteDescription=null;this.candidates=[];this.connectionState='new';}
 createDataChannel(){return new Channel()}
 async createOffer(){return {type:'offer',sdp:'offer'}}
 async createAnswer(){return {type:'answer',sdp:'answer'}}
 async setLocalDescription(v){this.localDescription={...v,toJSON(){return v}};this.onicecandidate?.({candidate:{toJSON:()=>({candidate:'early'})}})}
 async setRemoteDescription(v){this.remoteDescription=v}
 async addIceCandidate(v){this.candidates.push(v)}
 close(){this.closed=true}
}
globalThis.RTCPeerConnection=PC;
const sent=[],states=[];
const host=new RoomSession({signalURL:'unused',Net:class{},onState:(a,b)=>states.push([a,b])});
host.role='host';host.send=x=>sent.push(x);
for(const peer of ['a','b','c'])await host.handle({type:'peer-joined',peer});
assert.deepEqual([...host.peerAddresses.values()],['10.253.0.2','10.253.0.3','10.253.0.4']);
await assert.rejects(host.handle({type:'peer-joined',peer:'overflow'}),/peer limit/);
assert.deepEqual(sent.slice(0,2).map(x=>x.type),['offer','candidate'],'offer precedes locally queued ICE');
await host.handle({type:'candidate',peer:'a',payload:{candidate:'remote-before-answer'}});
assert.equal(host.connections.get('a').candidates.length,0);
await host.handle({type:'answer',peer:'a',payload:{type:'answer',sdp:'answer'}});
assert.equal(host.connections.get('a').candidates.length,1,'early remote candidate applied after description');
const old=host.channels.get('10.253.0.2'),oldPc=host.connections.get('a');await host.handle({type:'peer-left',peer:'a'});
const beforeStale=sent.length;oldPc.onicecandidate?.({candidate:{toJSON:()=>({candidate:'late'})}});assert.equal(sent.length,beforeStale,'late ICE from departed peer is not sent');
await host.handle({type:'peer-joined',peer:'d'});assert.equal(host.peerAddresses.get('d'),'10.253.0.2','reuses freed address');
old.onclose?.();assert.equal(host.channels.get('10.253.0.2').closed,false,'stale close preserves new peer');
await assert.rejects(host.handle({type:'peer-joined',peer:'d'}),/duplicate/);
const guest=new RoomSession({signalURL:'unused',Net:class{}});guest.role='guest';guest.send=()=>{};
await guest.handle({type:'candidate',peer:'g',payload:{candidate:'before-offer'}});
await guest.handle({type:'offer',peer:'g',payload:{type:'offer',sdp:'offer',virtualIP:'10.253.0.2'}});
assert.equal(guest.connections.get('g').candidates.length,1);
guest.close();assert.equal(guest.connections.size,0);assert.equal(guest.pendingRemoteCandidates.size,0);
host.close();assert.equal(host.connections.size,0);assert.equal(host.channels.size,0);
console.log('PASS: multi-peer lifecycle, address reuse, ICE ordering, duplicate peers and close');
