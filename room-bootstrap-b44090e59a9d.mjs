import {Net} from './assets/index-DynD-lan-5715b0496a.js';
import {mountRooms} from './rooms-c6a9d897bbcf.mjs';
import {createRoomBridge} from './room-bridge-50f5222888b6.mjs';
import {appendRoomLaunchArgs} from './room-launch-a0fc047b83e9.mjs';

// Set this string before loading this module; never put group secrets in it.
const signalURL = globalThis.WEBXASH_ROOMS_SIGNAL_URL;
const root = document.querySelector('#room-interface');
if (typeof signalURL !== 'string' || !signalURL) {
  root.textContent = 'Пробный режим: адрес сервиса комнат не задан.';
} else {
  try {
    const adapter = createRoomBridge({signalURL, Net});
    globalThis.__roomBuildArgs = (options, args) => {
      try { return appendRoomLaunchArgs(options, args, globalThis.__roomSession, globalThis.__roomPlayer); }
      catch (error) { alert(error.message); throw error; }
    };
    mountRooms(root, adapter);
  } catch {
    root.textContent = 'Не удалось подготовить комнаты. Проверьте конфигурацию сервиса.';
  }
}
