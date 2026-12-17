import {RoomSession} from './room-session-fc3bad4a1cfb.mjs';

// Accept only literal RFC1918 IPv4 plus explicit TCP port for local WS.
// Reject URL parser normalizations (decimal/octal addresses, escaped host, etc.).
export function localSignalURL(address) {
  if (typeof address !== 'string') throw new Error('Введите IPv4-адрес и порт, например 192.168.1.10:27100.');
  const match = /^(0|[1-9][0-9]{0,2})\.(0|[1-9][0-9]{0,2})\.(0|[1-9][0-9]{0,2})\.(0|[1-9][0-9]{0,2}):([1-9][0-9]{0,4})$/.exec(address.trim());
  if (!match) throw new Error('Введите IPv4-адрес и порт, например 192.168.1.10:27100.');
  const [a, b, c, d, port] = match.slice(1).map(Number);
  if ([a,b,c,d].some(n => n > 255) || port > 65535 || !(a===10 || (a===172 && b>=16 && b<=31) || (a===192 && b===168))) {
    throw new Error('Разрешён только локальный IPv4-адрес и порт от 1 до 65535.');
  }
  return `ws://${a}.${b}.${c}.${d}:${port}/ws`;
}

export function validateSignalURL(signalURL) {
  if (typeof signalURL !== 'string') throw new Error('Invalid signaling URL');
  const match = /^ws:\/\/([^/]+)\/ws$/.exec(signalURL);
  if (match && localSignalURL(match[1]) === signalURL) return new URL(signalURL);
  // Keep the existing encrypted signaling configuration for compatibility.
  if (/^wss:\/\//.test(signalURL) && !/[\s\\?#]/.test(signalURL)) {
    const url = new URL(signalURL);
    if (url.hostname && !url.username && !url.password && !url.search && !url.hash) return url;
  }
  // Loopback is reserved for automated local tests.
  if (/^ws:\/\/(localhost|127\.0\.0\.1|\[::1\]):[1-9][0-9]{0,4}\/ws$/.test(signalURL)) {
    const url = new URL(signalURL); if (Number(url.port) <= 65535) return url;
  }
  throw new Error('Signal URL must use WSS or an explicit private IPv4 WS endpoint');
}

// Isolated integration only: it opens signaling but does not launch a game.
export function createRoomsAdapter({signalURL, Net, Session = RoomSession, onSession = () => {}, onState = () => {}, timeoutMs = 15000}) {
  const url = validateSignalURL(signalURL);
  if (typeof Session !== 'function' || typeof Session.list !== 'function') throw new Error('RoomSession implementation required');
  if (typeof Net !== 'function') throw new Error('Xash Net constructor required');
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) throw new Error('Invalid timeout');
  let current = null, pending = false;
  const deadline = async (operation, onTimeout = () => {}) => {
    let timer;
    try {
      return await Promise.race([
        operation(),
        new Promise((_, reject) => { timer = setTimeout(() => { try { onTimeout(); } catch {} reject(new Error('signaling timeout')); }, timeoutMs); }),
      ]);
    } finally { clearTimeout(timer); }
  };
  async function open(role, payload, player) {
    if (pending || current) throw new Error('Room session already open or pending');
    pending = true;
    let session;
    try {
      session = new Session({signalURL: url.href, Net, onState});
      await deadline(() => session.open(role, payload), () => session.close());
      current = session;
      await onSession(session, {role, player});
      return session;
    } catch (error) {
      if (current === session) current = null;
      session?.close();
      throw error;
    } finally { pending = false; }
  }
  return {
    async list() {
      const rooms = await deadline(() => Session.list(url.href));
      if (!Array.isArray(rooms)) throw new Error('invalid room list');
      return rooms.map(({room, name, players, maxPlayers}) => ({id: room, name, players, maxPlayers}));
    },
    async create({player, name}) { return open('host', {name}, player); },
    async join({player, roomId}) {
      if (typeof roomId !== 'string' || !/^[0-9a-f]{32}$/i.test(roomId)) throw new Error('invalid room');
      return open('guest', roomId.toLowerCase(), player);
    },
    async leave() {
      if (pending) throw new Error('Room session pending');
      const old = current;
      current = null;
      if (old) { await old.close(); await onSession(null, {role: null}); }
    },
    getSession() { return current; },
  };
}
