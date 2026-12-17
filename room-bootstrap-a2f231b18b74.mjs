import {Net} from './assets/index-DynD-lan-5715b0496a.js';
import {mountRooms} from './rooms-1394704a92e0.mjs';
import {createRoomBridge, localSignalURL} from './room-bridge-953d3a0662ff.mjs';
import {appendRoomLaunchArgs} from './room-launch-a0fc047b83e9.mjs';

// A local server address is only used after an explicit user action.
const root = document.querySelector('#room-interface');
const wrap = document.createElement('section');
wrap.className = 'webxash-rooms';
const title = document.createElement('h2'); title.textContent = 'Игра с друзьями';
const info = document.createElement('p'); info.textContent = 'Введите адрес компьютера, на котором запущен сервер комнат. При запросе браузера разрешите доступ к локальной сети.';
const label = document.createElement('label'); label.textContent = 'Адрес сервера';
const input = document.createElement('input'); input.type = 'text'; input.placeholder = 'Например, 192.168.1.10:27100'; input.autocomplete = 'off'; input.maxLength = 21; label.append(input);
const button = document.createElement('button'); button.type = 'button'; button.textContent = 'Показать комнаты';
const status = document.createElement('p'); status.setAttribute('role', 'status');
wrap.append(title, info, label, button, status); root.append(wrap);
// A link can prefill an address, but never starts network requests by itself.
try { const p = new URLSearchParams(location.hash.slice(1)); const v = p.get('lan'); if (v && v.length <= 21) { localSignalURL(v); input.value = v; } } catch {}
button.addEventListener('click', () => {
  try {
    const signalURL = localSignalURL(input.value);
    const adapter = createRoomBridge({signalURL, Net});
    globalThis.__roomBuildArgs = (options, args) => {
      try { return appendRoomLaunchArgs(options, args, globalThis.__roomSession, globalThis.__roomPlayer); }
      catch (error) { alert(error.message); throw error; }
    };
    root.replaceChildren();
    mountRooms(root, adapter);
  } catch (error) { status.textContent = error.message || 'Не удалось подготовить комнаты.'; }
});
