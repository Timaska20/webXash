import {createRoomsAdapter, localSignalURL} from './room-adapter-d88d43034351.mjs';
export {localSignalURL};

export function createRoomBridge({signalURL, Net, Session, target = globalThis, timeoutMs = 30000}) {
  let peerOpen = false, peerFailure = null, waiting = null;
  function onState(state) {
    if (state === 'peer-open') { peerOpen = true; waiting?.resolve(); }
    const sessionLost = state === 'closed' || (target.__roomSession?.role === 'guest' && ['peer-failed', 'peer-closed'].includes(state));
    if (['error', 'closed', 'peer-failed', 'peer-closed'].includes(state)) { peerFailure = new Error('peer connection unavailable'); waiting?.reject(peerFailure); }
    if (sessionLost && target.__roomSession) {
      target.__roomSession = null; target.__roomPlayer = null;
      target.document?.body?.classList.remove('webxash-room-active');
      if (typeof target.dispatchEvent === 'function' && typeof target.Event === 'function') target.dispatchEvent(new target.Event('webxash-room-lost'));
    }
  }
  async function waitForPeer() {
    if (peerOpen) return;
    if (peerFailure) throw peerFailure;
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => { waiting = null; reject(new Error('peer connection timed out')); }, timeoutMs);
      waiting = {
        resolve() { clearTimeout(timer); waiting = null; resolve(); },
        reject(error) { clearTimeout(timer); waiting = null; reject(error); },
      };
    });
  }
  const options = {signalURL, Net, onState, onSession: async (session, meta) => {
    if (!session) { target.__roomSession = null; target.__roomPlayer = null; target.document?.body?.classList.remove('webxash-room-active'); return; }
    if (target.__roomXash?.running) throw new Error('reload page before starting another room');
    if (meta.role === 'guest') await waitForPeer();
    target.__roomSession = session;
    target.__roomPlayer = meta.player;
    target.document?.body?.classList.add('webxash-room-active');
  }};
  if (Session) options.Session = Session;
  const base = createRoomsAdapter(options);
  function validatePlayer(value) {
    if (!/^[A-Za-z0-9_-]{1,24}$/.test(value || '')) {
      const error = new Error('Имя игрока: до 24 латинских букв, цифр, дефисов или подчёркиваний.');
      error.isValidation = true;
      throw error;
    }
  }
  return {
    list: data => base.list(data),
    async create(data) { validatePlayer(data.player); peerOpen = false; peerFailure = null; return base.create(data); },
    async join(data) { validatePlayer(data.player); peerOpen = false; peerFailure = null; return base.join(data); },
    leave: () => base.leave(),
    getSession: () => base.getSession(),
  };
}
