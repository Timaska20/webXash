import { RoomNet } from './room-net.mjs';

// Prototype only. Caller supplies Net from the deployed Xash bundle.
export class RoomSession {
  constructor({signalURL, Net, onState = () => {}}) {
    this.url = signalURL; this.Net = Net; this.onState = onState;
    this.connections = new Map(); this.channels = new Map();
    this.nextGuest = 2; this.adapter = null;
    this.room = null; this.role = null; this.ws = null;
  }
  async open(role, room) {
    if (role !== 'host' && role !== 'guest') throw new Error('invalid room role');
    this.role = role;
    this.ws = new WebSocket(this.url);
    await new Promise((resolve, reject) => {
      this.ws.onopen = resolve; this.ws.onerror = () => reject(new Error('signaling unavailable'));
    });
    this.ws.onclose = () => {
      this._fail?.(new Error('signaling connection closed'));
      this.onState('closed');
    };
    let messages = Promise.resolve();
    this.ws.onmessage = ev => {
      messages = messages.then(() => this.handle(JSON.parse(ev.data)))
        .catch(e => this.onState('error', String(e)));
    };
    const ready = new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('room setup timed out')), 10000);
      this._ready = value => { clearTimeout(timer); resolve(value); };
      this._fail = error => { clearTimeout(timer); reject(error); };
    });
    const hostOptions = role === 'host' && room && typeof room === 'object' ? room : {};
    this.send(role === 'host' ? {type:'create',group:hostOptions.group,name:hostOptions.name} : {type:'join',room});
    return ready;
  }
  static async list(signalURL, group) {
    const ws = new WebSocket(signalURL);
    return await new Promise((resolve, reject) => {
      const timer = setTimeout(() => { ws.close(); reject(new Error('room list timed out')); }, 10000);
      ws.onopen = () => ws.send(JSON.stringify({type:'list',group}));
      ws.onerror = () => { clearTimeout(timer); reject(new Error('signaling unavailable')); };
      ws.onmessage = event => {
        clearTimeout(timer);
        try { const m=JSON.parse(event.data); if(m.type!=='rooms') throw new Error('room list unavailable'); resolve(m.rooms); }
        catch(e) { reject(e); }
        finally { ws.close(); }
      };
    });
  }
  send(message) { if (this.ws?.readyState === WebSocket.OPEN) this.ws.send(JSON.stringify(message)); }
  // Must be called before xash.init(), so Emscripten receives this Net.
  attachXash(xash) {
    xash.net = new this.Net(xash);
    this.adapter = new RoomNet(xash.net).install();
    for (const [address, dc] of this.channels) this.adapter.addPeer(address, dc);
  }
  observeChannel(address, dc) {
    this.channels.set(address, dc);
    if (this.adapter) this.adapter.addPeer(address, dc);
    dc.onopen = () => this.onState('peer-open', address);
    dc.onclose = () => { this.adapter?.removePeer(address); this.channels.delete(address); this.onState('peer-closed',address); };
  }
  newConnection(peer) {
    const pc = new RTCPeerConnection({iceServers:[]});
    this.connections.set(peer, pc);
    const pending = [];
    let advertised = false;
    pc.onicecandidate = e => {
      if (!e.candidate) return;
      if (!advertised) pending.push(e.candidate.toJSON());
      else this.send({type:'candidate',peer,payload:e.candidate.toJSON()});
    };
    return {pc, advertise: () => {
      advertised = true;
      for (const candidate of pending) this.send({type:'candidate',peer,payload:candidate});
    }};
  }
  async handle(m) {
    this.onState('signal', m.type);
    if (m.type === 'created' || m.type === 'joined') {
      this.room = m.room || this.room; this.peer = m.peer;
      this.onState(m.type,m); this._ready?.(m); this._ready = null; return;
    }
    if (m.type === 'error' || m.type === 'unavailable') { this._fail?.(new Error(m.error || 'signaling unavailable')); this.onState('error',m); return; }
    if (m.type === 'peer-left') {
      const pc = this.connections.get(m.peer); pc?.close(); this.connections.delete(m.peer); return;
    }
    if (m.type === 'peer-joined' && this.role === 'host') {
      if (this.nextGuest > 254) throw new Error('virtual address capacity exhausted');
      const address = `10.253.0.${this.nextGuest++}`;
      const {pc,advertise} = this.newConnection(m.peer);
      this.observeChannel(address,pc.createDataChannel('packet',{ordered:false,maxRetransmits:0}));
      await pc.setLocalDescription(await pc.createOffer());
      this.send({type:'offer',peer:m.peer,payload:{...pc.localDescription.toJSON(),virtualIP:address}});
      advertise(); return;
    }
    if (m.type === 'offer' && this.role === 'guest') {
      const {pc,advertise} = this.newConnection(m.peer || 'host');
      this.virtualIP = m.payload.virtualIP;
      if (!/^10\.253\.0\.(?:[2-9]|[1-9]\d|1\d\d|2[0-4]\d|25[0-4])$/.test(this.virtualIP)) throw new Error('invalid guest address');
      pc.ondatachannel = e => this.observeChannel('10.253.0.1',e.channel);
      await pc.setRemoteDescription({type:m.payload.type,sdp:m.payload.sdp});
      await pc.setLocalDescription(await pc.createAnswer());
      this.send({type:'answer',payload:pc.localDescription.toJSON()}); advertise(); return;
    }
    const pc = this.connections.get(m.peer || 'host');
    if (!pc) throw new Error(`unknown peer ${m.peer}`);
    if (m.type === 'answer') await pc.setRemoteDescription(m.payload);
    if (m.type === 'candidate') await pc.addIceCandidate(m.payload);
  }
  close() {
    for (const pc of this.connections.values()) pc.close();
    this.connections.clear(); this.ws?.close();
  }
}
