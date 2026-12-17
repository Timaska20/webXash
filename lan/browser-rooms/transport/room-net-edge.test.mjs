import assert from 'node:assert/strict';
import {RoomNet} from './room-net.mjs';
function fake(){
 const mem=new ArrayBuffer(65536);const em={HEAPU8:new Uint8Array(mem),HEAP16:new Int16Array(mem),HEAP32:new Int32Array(mem),Module:{___errno_location:()=>128},setValue:(p,v)=>new Int32Array(mem)[p>>2]=v};
 return {em,sockets:new Map(),readSockaddrFast(p){return [[...em.HEAPU8.slice(p+4,p+8)],(em.HEAPU8[p+2]<<8)|em.HEAPU8[p+3]]},bind(fd,p){this.sockets.set(fd,{family:2,addr:{port:(em.HEAPU8[p+2]<<8)|em.HEAPU8[p+3]}});return 0},closesocket(fd){this.sockets.delete(fd);return 0},recvfrom(){},sendto(){},sendtoBatch(){}};
}
function addr(n,p,ip,port){n.em.HEAPU8.set([0,2,port>>8,port&255,...ip.split('.').map(Number)],p)}
function channel(){return {readyState:'open',bufferedAmount:0,sent:[],handlers:{},addEventListener(t,fn){(this.handlers[t]??=[]).push(fn)},send(data){this.sent.push([...data])},emit(t,value){for(const fn of this.handlers[t]||[])fn(value)}}}
function frame(src,dst,body){return Uint8Array.from([src>>8,src&255,dst>>8,dst&255,...body]).buffer}
const n=fake(), net=new RoomNet(n,{maxPackets:2,maxBufferedBytes:12}).install();
addr(n,200,'0.0.0.0',27015);n.bind(1,200,16);
const a=channel(),b=channel(),c=channel();net.addPeer('10.253.0.2',a);net.addPeer('10.253.0.3',b);net.addPeer('10.253.0.4',c);
a.emit('message',{data:frame(40001,27015,[1])});b.emit('message',{data:frame(40002,27015,[2])});
c.emit('message',{data:frame(40003,27015,[3])});assert.equal(net.stats.dropped,1,'bounded per-socket queue');
net.removePeer('10.253.0.2',a);assert.equal(n.recvfrom(1,500,10,0,600,700),1);assert.equal(n.em.HEAPU8[500],2,'disconnected peer queued packet removed');
const a2=channel();net.addPeer('10.253.0.2',a2);net.removePeer('10.253.0.2',a);assert.equal(net.peers.get('10.253.0.2'),a2,'old close cannot remove replacement');
a.emit('message',{data:frame(40001,27015,[9])});assert.equal(n.recvfrom(1,500,10,0,600,700),-1,'old peer messages cannot spoof replacement');
a2.emit('message',{data:frame(40001,27015,[4])});n.closesocket(1);addr(n,200,'0.0.0.0',27015);n.bind(1,200,16);
assert.equal(n.recvfrom(1,500,10,0,600,700),-1,'fd reuse clears queue');
assert.throws(()=>net.addPeer('10.253.00.2',channel()),/invalid/);
// Broadcast continues to healthy peers when another is backpressured or throws.
a2.bufferedAmount=12;b.send=()=>{throw new Error('closed concurrently')};addr(n,240,'255.255.255.255',27015);n.em.HEAPU8.set([8,9],300);
assert.doesNotThrow(()=>n.sendto(1,300,2,0,240,16));assert.equal(c.sent.length,1);assert.equal(net.stats.backpressure,1);assert.equal(net.stats.sendErrors,1);
// sendtoBatch preserves packet boundaries and writes each datagram separately.
addr(n,240,'10.253.0.4',27015);n.em.HEAP32[800>>2]=300;n.em.HEAP32[(800>>2)+1]=302;n.em.HEAP32[820>>2]=2;n.em.HEAP32[(820>>2)+1]=1;n.em.HEAPU8[302]=7;
assert.equal(n.sendtoBatch(1,800,820,2,0,240,16),3);assert.equal(c.sent.length,3);assert.deepEqual(c.sent.slice(1).map(x=>x.slice(4)),[[8,9],[7]]);
console.log('PASS: 3 peers, bounded queues, fd/address reuse, backpressure, throwing channel, and batched packets');
