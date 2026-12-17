import { RoomNet } from './room-net-31727f1021ed.mjs';

// Prototype only. Caller supplies Net from the deployed Xash bundle.
export class RoomSession {
  constructor({signalURL, Net, onState = () => {}, maxPeers = 3}) {
    if (!Number.isInteger(maxPeers) || maxPeers < 1 || maxPeers > 253) throw new Error('invalid peer limit');
    this.url = signalURL; this.Net = Net; this.onState = onState;
    this.maxPeers = maxPeers;
    this.connections = new Map(); this.channels = new Map();
    this.peerAddresses = new Map(); this.pendingRemoteCandidates = new Map(); this.adapter = null;
    this.room = null; this.role = null; this.ws = null;
  }
  async open(role, room) {
    if (role !== 'host' && role !== 'guest') throw new Error('invalid room role');
    if (this.ws) throw new Error('session already opened; create a new session to reconnect');
    this.role = role;
    this.ws = new WebSocket(this.url);
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => { this.ws.close(); reject(new Error('signaling timed out')); },10000);
      this.ws.onopen = () => { clearTimeout(timer); resolve(); };
      this.ws.onerror = () => { clearTimeout(timer); reject(new Error('signaling unavailable')); };
    });
    this.ws.onclose = () => {
      this._fail?.(new Error('signaling connection closed'));
      this.closePeers();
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
  send(message) {
    if (this.ws?.readyState !== WebSocket.OPEN) return;
    try { this.ws.send(JSON.stringify(message)); }
    catch { this.onState('error','signaling send failed'); }
  }
  // Must be called before xash.init(), so Emscripten receives this Net.
  attachXash(xash) {
    xash.net = new this.Net(xash);
    this.adapter = new RoomNet(xash.net).install();
    for (const [address, dc] of this.channels) this.adapter.addPeer(address, dc);
  }
  observeChannel(address, dc) {
    if (this.channels.has(address)) { dc.close(); this.onState('error','duplicate peer data channel'); return; }
    this.channels.set(address, dc);
    if (this.adapter) this.adapter.addPeer(address, dc);
    dc.onopen = () => this.onState('peer-open', address);
    dc.onclose = () => {
      if (this.channels.get(address) !== dc) return;
      this.adapter?.removePeer(address, dc); this.channels.delete(address); this.onState('peer-closed',address);
    };
  }
  newConnection(peer) {
    if (this.connections.has(peer)) throw new Error('duplicate peer connection');
    const pc = new RTCPeerConnection({iceServers:[]});
    this.connections.set(peer, pc);
    pc.onconnectionstatechange = () => {
      if (this.connections.get(peer) === pc && pc.connectionState === 'failed') this.onState('peer-failed', peer);
    };
    const pending = [];
    let advertised = false;
    pc.onicecandidate = e => {
      if (this.connections.get(peer) !== pc) return;
      if (!e.candidate) return;
      if (!advertised) {
        if (pending.length >= 64) { this.onState('error','too many local ICE candidates'); return; }
        pending.push(e.candidate.toJSON());
      }
      else this.send({type:'candidate',peer,payload:e.candidate.toJSON()});
    };
    return {pc, advertise: () => {
      if (this.connections.get(peer) !== pc) return;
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
      const address = this.peerAddresses.get(m.peer);
      const channel = address && this.channels.get(address);
      if (channel) { this.adapter?.removePeer(address, channel); this.channels.delete(address); channel.close(); }
      this.peerAddresses.delete(m.peer); this.pendingRemoteCandidates.delete(m.peer);
      const pc = this.connections.get(m.peer); this.connections.delete(m.peer); pc?.close(); return;
    }
    if (m.type === 'peer-joined' && this.role === 'host') {
      if (!m.peer || this.connections.has(m.peer)) throw new Error('duplicate or invalid peer');
      if (this.connections.size >= this.maxPeers) throw new Error('peer limit reached');
      const used = new Set(this.peerAddresses.values());
      let number = 2; while (number <= 254 && used.has(`10.253.0.${number}`)) number++;
      if (number > 254) throw new Error('virtual address capacity exhausted');
      const address = `10.253.0.${number}`;
      this.peerAddresses.set(m.peer,address);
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
      await this.flushCandidates(m.peer || 'host',pc);
      await pc.setLocalDescription(await pc.createAnswer());
      this.send({type:'answer',payload:pc.localDescription.toJSON()}); advertise(); return;
    }
    const key = m.peer || 'host', pc = this.connections.get(key);
    if (m.type === 'candidate' && (!pc || !pc.remoteDescription)) {
      if ((!pc && this.role === 'host') || (!pc && this.pendingRemoteCandidates.size && !this.pendingRemoteCandidates.has(key))) throw new Error('unknown candidate peer');
      const pending = this.pendingRemoteCandidates.get(key) || [];
      if (pending.length >= 64) throw new Error('too many pending ICE candidates');
      pending.push(m.payload); this.pendingRemoteCandidates.set(key,pending); return;
    }
    if (!pc) throw new Error(`unknown peer ${m.peer}`);
    if (m.type === 'answer') { await pc.setRemoteDescription(m.payload); await this.flushCandidates(key,pc); }
    if (m.type === 'candidate') await pc.addIceCandidate(m.payload);
  }
  async flushCandidates(peer,pc) {
    const pending = this.pendingRemoteCandidates.get(peer) || [];
    this.pendingRemoteCandidates.delete(peer);
    for (const candidate of pending) await pc.addIceCandidate(candidate);
  }
  closePeers() {
    const connections = [...this.connections.values()];
    this.connections.clear();
    for (const [address,channel] of this.channels) { this.adapter?.removePeer(address,channel); channel.close(); }
    this.channels.clear();
    for (const pc of connections) pc.close();
    this.peerAddresses.clear(); this.pendingRemoteCandidates.clear();
  }
  close() {
    this.closePeers(); this.ws?.close();
  }
}
