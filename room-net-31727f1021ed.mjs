// Isolated prototype; requires Xash Net with an initialized Emscripten module.
// The peer's virtual IPv4 is assigned by the signaling/session layer, not
// taken from an untrusted incoming datagram. Data channels must be binary.
class RoomNet {
  constructor(net, {maxPackets = 128, maxBufferedBytes = 256 * 1024} = {}) {
    this.net = net;
    this.maxPackets = maxPackets;
    this.maxBufferedBytes = maxBufferedBytes;
    this.ports = new Map();
    this.queues = new Map();
    this.peers = new Map();
    this.stats = {sent:0, received:0, delivered:0, noSocket:0, noPeer:0, noPort:0, dropped:0, backpressure:0, sendErrors:0, polls:{}};
    this.trace = [];
    this.ephemeral = 40000;
    this.original = {};
  }
  addPeer(ip, channel) {
    if (!/^10\.253\.\d{1,3}\.\d{1,3}$/.test(ip) || ip.split('.').some(n => Number(n)>255 || String(Number(n))!==n) || ['0','255'].includes(ip.split('.')[3])) throw new Error('invalid virtual address');
    if (this.peers.has(ip)) throw new Error('duplicate peer');
    this.peers.set(ip, channel);
    this.record('peer-add', {ip, state:channel.readyState});
    channel.addEventListener('open', () => this.record('peer-open', {ip, state:channel.readyState}));
    channel.addEventListener('close', () => this.record('peer-close', {ip, state:channel.readyState}));
    channel.binaryType = 'arraybuffer';
    channel.addEventListener('message', event => {
      if (this.peers.get(ip) === channel) this.receive(ip, event.data);
    });
  }
  record(event, fields = {}) {
    this.trace.push({event, ...fields});
    if (this.trace.length > 200) this.trace.shift();
  }
  diagnostics() {
    return {stats:structuredClone(this.stats), ports:[...this.ports], peers:[...this.peers].map(([ip,ch])=>({ip,state:ch.readyState})), trace:[...this.trace]};
  }
  removePeer(ip, expectedChannel) {
    if (expectedChannel && this.peers.get(ip) !== expectedChannel) return;
    if (!this.peers.delete(ip)) return;
    for (const [fd, queue] of this.queues) {
      this.queues.set(fd, queue.filter(packet => packet.ip.join('.') !== ip));
    }
    this.record('peer-remove',{ip});
  }
  receive(ip, data) {
    this.stats.received++;
    if (!this.peers.has(ip) || !(data instanceof ArrayBuffer) || data.byteLength < 5 || data.byteLength > 8196) { this.record('drop',{reason:'invalid-frame',ip}); return; }
    const bytes = new Uint8Array(data);
    const src = (bytes[0] << 8) | bytes[1], dst = (bytes[2] << 8) | bytes[3];
    const fd = [...this.ports].find(([, port]) => port === dst)?.[0];
    if (fd === undefined || !src) { this.stats.noSocket++; this.record('drop',{reason:'no-socket',ip,src,dst,size:data.byteLength-4}); return; }
    const queue = this.queues.get(fd);
    if (!queue || queue.length >= this.maxPackets) { this.stats.dropped++; this.record('drop',{reason:'queue-full',fd}); return; }
    queue.push({ip: ip.split('.').map(Number), port: src, data: bytes.slice(4)});
    this.record('enqueue',{fd,ip,src,dst,size:data.byteLength-4});
  }
  send(fd, data, ip, dst) {
    const src = this.ports.get(fd);
    if (!src || !dst || data.length === 0 || data.length > 8192) { this.stats.noPort++; this.record('drop',{reason:'invalid-send',fd,src,dst,size:data.length}); return; }
    const frame = new Uint8Array(data.length + 4);
    frame[0] = src >> 8; frame[1] = src & 255;
    frame[2] = dst >> 8; frame[3] = dst & 255;
    frame.set(data, 4);
    const address = ip.join('.');
    const targets = address === '255.255.255.255' ? [...this.peers.values()] : [this.peers.get(address)];
    let count = 0, open = 0;
    for (const channel of targets) {
      if (channel?.readyState !== 'open') continue;
      open++;
      if ((channel.bufferedAmount || 0) + frame.byteLength > this.maxBufferedBytes) {
        this.stats.backpressure++; continue;
      }
      try { channel.send(frame); count++; } catch { this.stats.sendErrors++; }
    }
    this.stats.sent += count;
    if (!open) this.stats.noPeer++;
    this.record('send',{fd,src,dst,ip:address,size:data.length,targets:count});
  }
  install() {
    const n = this.net;
    for (const name of ['bind', 'closesocket', 'recvfrom', 'sendto', 'sendtoBatch']) this.original[name] = n[name];
    const self = this;
    n.bind = function(fd, ptr, len) {
      const result = self.original.bind.call(this, fd, ptr, len);
      if (result !== 0) return result;
      // IPv6 sockets exist even when the virtual transport is IPv4-only.
      // Keep them out of the IPv4 port map; recvfrom reports would-block.
      const family = n.sockets.get(fd)?.family;
      self.record('bind',{fd,family,requested:n.readSockaddrFast(ptr)[1],result});
      if (family !== undefined && family !== 2) return result;
      let [, port] = n.readSockaddrFast(ptr);
      if (!port) {
        while ([...self.ports.values()].includes(self.ephemeral) && self.ephemeral <= 65535) self.ephemeral++;
        if (self.ephemeral > 65535) return -1;
        port = self.ephemeral++;
        const sock = n.sockets.get(fd);
        if (sock?.addr) sock.addr.port = port;
      }
      if ([...self.ports].some(([other, value]) => fd !== other && value === port)) return -1;
      self.ports.set(fd, port); self.queues.set(fd, []);
      self.record('bound',{fd,family,port});
      return result;
    };
    n.closesocket = function(fd) { self.ports.delete(fd); self.queues.delete(fd); return self.original.closesocket.call(this,fd); };
    n.recvfrom = function(fd, buf, len, flags, addr, addrLen) {
      self.stats.polls[fd] = (self.stats.polls[fd] || 0) + 1;
      const queue = self.queues.get(fd), packet = queue?.shift();
      if (!packet) { const ptr = n.em.Module.___errno_location(); n.em.setValue(ptr, 73, 'i32'); return -1; }
      self.record('recvfrom',{fd,ip:packet.ip.join('.'),src:packet.port,size:packet.data.length});
      const size = Math.min(len, packet.data.length);
      self.stats.delivered++;
      n.em.HEAPU8.set(packet.data.subarray(0, size), buf);
      if (addr) {
        n.em.HEAP16[addr >> 1] = 2;
        n.em.HEAPU8[addr+2] = packet.port >> 8; n.em.HEAPU8[addr+3] = packet.port & 255;
        n.em.HEAPU8.set(packet.ip, addr+4);
      }
      if (addrLen) n.em.HEAP32[addrLen >> 2] = 16;
      return size;
    };
    n.sendto = function(fd, buf, len, flags, addr) {
      const [ip, port] = n.readSockaddrFast(addr);
      self.send(fd, n.em.HEAPU8.slice(buf, buf+len), ip, port);
      return len;
    };
    n.sendtoBatch = function(fd, bufs, lens, count, flags, addr) {
      const [ip, port] = n.readSockaddrFast(addr); let total=0;
      for(let i=0;i<count;i++) {
        const ptr=n.em.HEAP32[(bufs>>2)+i], size=n.em.HEAP32[(lens>>2)+i];
        self.send(fd,n.em.HEAPU8.slice(ptr,ptr+size),ip,port); total+=size;
      }
      return total;
    };
    return this;
  }
}
export { RoomNet };
