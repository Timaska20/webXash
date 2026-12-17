import assert from 'node:assert/strict';
import {RoomNet} from './room-net.mjs';
function fakeNet(){
 const buffer=new ArrayBuffer(65536);const e={HEAPU8:new Uint8Array(buffer),HEAP16:new Int16Array(buffer),HEAP32:new Int32Array(buffer),Module:{___errno_location:()=>128},setValue:(p,v)=>new Int32Array(buffer)[p>>2]=v};
 return {em:e,sockets:new Map(),readSockaddrFast(p){return [[...e.HEAPU8.slice(p+4,p+8)],(e.HEAPU8[p+2]<<8)|e.HEAPU8[p+3]]},bind(fd,p){this.sockets.set(fd,{addr:{port:(e.HEAPU8[p+2]<<8)|e.HEAPU8[p+3]}});return 0},closesocket(fd){this.sockets.delete(fd);return 0},recvfrom(){},sendto(){},sendtoBatch(){}};
}
function address(net,p,ip,port){net.em.HEAPU8.set([0,2,port>>8,port&255,...ip.split('.').map(Number)],p)}
function channel(){return {readyState:'open',handlers:[],addEventListener(type,fn){if(type==='message')this.handlers.push(fn)},send(data){const copy=data.slice().buffer; for(const fn of this.other.handlers)fn({data:copy})}}}
const host=fakeNet(),guest=fakeNet(),h=new RoomNet(host).install(),g=new RoomNet(guest).install();
const hc=channel(),gc=channel();hc.other=gc;gc.other=hc;h.addPeer('10.253.0.2',hc);g.addPeer('10.253.0.1',gc);
address(host,200,'0.0.0.0',27015);host.bind(1,200,16);
address(host,220,'0.0.0.0',27005);host.bind(2,220,16);
address(guest,200,'0.0.0.0',27005);guest.bind(3,200,16);
address(guest,220,'10.253.0.1',27015);guest.em.HEAPU8.set([1,2,3],300);guest.sendto(3,300,3,0,220,16);
assert.equal(host.recvfrom(2,400,100,0,500,600),-1,'client socket must not receive packet for server socket');
assert.equal(host.recvfrom(1,400,100,0,500,600),3);assert.deepEqual([...host.em.HEAPU8.slice(400,403)],[1,2,3]);
assert.deepEqual(host.readSockaddrFast(500),[[10,253,0,2],27005]);
address(host,220,'10.253.0.2',27005);host.em.HEAPU8.set([8,9],300);host.sendto(1,300,2,0,220,16);
assert.equal(guest.recvfrom(3,400,100,0,500,600),2);assert.deepEqual(guest.readSockaddrFast(500),[[10,253,0,1],27015]);
assert.deepEqual([...guest.em.HEAPU8.slice(400,402)],[8,9]);
h.removePeer('10.253.0.2');guest.sendto(3,300,3,0,220,16);assert.equal(host.recvfrom(1,400,100,0,500,600),-1);
console.log('PASS: socket routing, two-way framing, address attribution and peer removal');
