import {RoomSession} from '../transport/room-session.mjs';

// Isolated integration only: it opens signaling but does not launch a game.
export function createRoomsAdapter({signalURL, Net, Session = RoomSession, onSession = () => {}, onState = () => {}, timeoutMs = 15000}) {
  const url = new URL(signalURL);
  const isLoopback = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  if (!(url.protocol === 'wss:' || (url.protocol === 'ws:' && isLoopback)) || url.username || url.password || url.search || url.hash) {
    throw new Error('Signal URL must use WSS or loopback WS and contain no credentials, query or fragment');
  }
  if (typeof Session !== 'function' || typeof Session.list !== 'function') throw new Error('RoomSession implementation required');
  if (typeof Net !== 'function') throw new Error('Xash Net constructor required');
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) throw new Error('Invalid timeout');
  let current = null, pending = false;
  const groupCode = value => {
    if (typeof value !== 'string' || !/^[0-9a-f]{32}$/i.test(value)) throw new Error('invalid group');
    return value.toLowerCase();
  };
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
    async list({group}) {
      const rooms = await deadline(() => Session.list(url.href, groupCode(group)));
      if (!Array.isArray(rooms)) throw new Error('invalid room list');
      return rooms.map(({room, name, players, maxPlayers}) => ({id: room, name, players, maxPlayers}));
    },
    async create({group, player, name}) { return open('host', {group: groupCode(group), name}, player); },
    async join({group, player, roomId}) {
      groupCode(group); // The backend authorizes joining by opaque room token.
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
