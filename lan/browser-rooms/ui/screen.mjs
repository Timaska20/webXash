import {mountRooms} from './rooms.mjs';
import {createRoomsAdapter} from './session-adapter.mjs';

// The hosting application supplies its own signaling URL and Xash Net class.
// Mounting constructs UI and adapter but makes no signaling requests.
export function mountRoomsScreen(root, options) {
  const adapter = createRoomsAdapter(options);
  const ui = mountRooms(root, adapter);
  return {adapter, destroy: ui.destroy};
}
