/* Isolated UI prototype. The caller provides the networking adapter. */
export function mountRooms(root, adapter) {
  const doc = root.ownerDocument;
  const element = (tag, text, className) => {
    const el = doc.createElement(tag);
    if (text !== undefined) el.textContent = String(text);
    if (className) el.className = className;
    return el;
  };
  const section = element('section', undefined, 'webxash-rooms');
  const title = element('h2', 'Игра с друзьями');
  const intro = element('p', 'Создайте код компании и передайте его друзьям, чтобы увидеть общие комнаты.');
  const groupLabel = element('label', 'Код компании');
  const group = element('input');
  group.autocomplete = 'off'; group.maxLength = 32; group.spellcheck = false; group.placeholder = '32 символа: 0–9 и a–f';
  groupLabel.append(group);
  const groupControls = element('div', undefined, 'webxash-rooms-controls webxash-rooms-code-controls');
  const playerLabel = element('label', 'Ваше имя');
  const player = element('input');
  player.autocomplete = 'nickname'; player.maxLength = 32; player.placeholder = 'Имя игрока';
  playerLabel.append(player);
  const roomLabel = element('label', 'Название новой комнаты');
  const room = element('input');
  room.autocomplete = 'off'; room.maxLength = 64; room.placeholder = 'Например, Вечерняя игра';
  roomLabel.append(room);
  const controls = element('div', undefined, 'webxash-rooms-controls');
  const button = (text) => { const b = element('button', text); b.type = 'button'; return b; };
  const generate = button('Создать код');
  const copy = button('Скопировать код');
  groupControls.append(generate, copy);
  const refresh = button('Найти комнаты');
  const create = button('Создать комнату');
  const leave = button('Покинуть комнату');
  leave.hidden = true;
  controls.append(refresh, create, leave);
  const status = element('p', 'Введите код компании и своё имя.');
  status.setAttribute('role', 'status'); status.setAttribute('aria-live', 'polite');
  const list = element('ul', undefined, 'webxash-rooms-list');
  section.append(title, intro, groupLabel, groupControls, playerLabel, roomLabel, controls, status, list);
  root.append(section);
  let busy = false, joined = false, destroyed = false, operation = 0;
  let roomButtons = [], listedGroup = null;
  function applyState() {
    const locked = busy || joined || destroyed;
    group.disabled = player.disabled = room.disabled = locked;
    generate.disabled = locked;
    copy.disabled = busy || destroyed || !/^[0-9a-f]{32}$/i.test(group.value.trim());
    refresh.disabled = create.disabled = locked;
    leave.disabled = busy || !joined || destroyed;
    leave.hidden = !joined;
    for (const b of roomButtons) b.disabled = locked;
  }
  function values(needsRoom) {
    const company = group.value.trim().toLowerCase(), nickname = player.value.trim(), roomName = room.value.trim();
    if (!company) throw new Error('Введите код компании.');
    if (!/^[0-9a-f]{32}$/.test(company)) throw new Error('Код компании должен содержать 32 символа: цифры 0–9 и буквы a–f.');
    if (!nickname) throw new Error('Введите имя игрока.');
    if (needsRoom && !roomName) throw new Error('Введите название комнаты.');
    if (nickname.length > 32 || roomName.length > 64) throw new Error('Проверьте длину введённых данных.');
    if (needsRoom && (new TextEncoder().encode(roomName).length > 80 || /[\x00-\x1f\x7f]/.test(roomName))) throw new Error('Название комнаты слишком длинное или содержит недопустимые символы.');
    return {group: company, player: nickname, name: roomName};
  }
  function displayError(error) {
    // Network errors and server-supplied strings can contain private or technical data.
    // Only validation messages raised here are shown verbatim.
    status.textContent = error?.isValidation ? error.message : 'Не удалось выполнить действие. Проверьте соединение и попробуйте снова.';
  }
  function checkedValues(needsRoom) {
    try { return values(needsRoom); }
    catch (error) { error.isValidation = true; throw error; }
  }
  async function run(label, action) {
    if (busy || destroyed) return;
    const seq = ++operation;
    busy = true; status.textContent = label; applyState();
    try { await action(() => !destroyed && operation === seq); }
    catch (error) { if (!destroyed && operation === seq) displayError(error); }
    finally { if (!destroyed && operation === seq) { busy = false; applyState(); } }
  }
  function clearRooms() { list.replaceChildren(); roomButtons = []; listedGroup = null; }
  group.addEventListener('input', () => { clearRooms(); applyState(); });
  generate.addEventListener('click', () => {
    if (busy || joined || destroyed) return;
    const crypto = doc.defaultView?.crypto;
    if (!crypto?.getRandomValues) {
      status.textContent = 'Не удалось создать код в этом браузере.';
      return;
    }
    try {
      const bytes = crypto.getRandomValues(new Uint8Array(16));
      group.value = Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('');
      clearRooms(); status.textContent = 'Код создан. Скопируйте и передайте его друзьям.'; applyState();
    } catch {
      status.textContent = 'Не удалось создать код в этом браузере.';
    }
  });
  copy.addEventListener('click', () => run('Копируем код…', async (active) => {
    const value = group.value.trim().toLowerCase();
    if (!/^[0-9a-f]{32}$/.test(value)) { const error = new Error('Проверьте код компании.'); error.isValidation = true; throw error; }
    if (!doc.defaultView?.navigator?.clipboard?.writeText) throw new Error('Clipboard unavailable');
    await doc.defaultView.navigator.clipboard.writeText(value);
    if (active()) status.textContent = 'Код скопирован. Передайте его друзьям.';
  }));
  function renderRooms(rooms, company) {
    list.replaceChildren(); roomButtons = [];
    listedGroup = company;
    if (!Array.isArray(rooms) || rooms.length === 0) {
      list.append(element('li', 'Комнат пока нет. Можно создать свою.'));
      return;
    }
    for (const entry of rooms.slice(0, 100)) {
      if (!entry || typeof entry.id !== 'string' || typeof entry.name !== 'string' || entry.id.length > 256) continue;
      const item = element('li');
      const name = element('span', entry.name.slice(0, 64));
      const count = Number.isInteger(entry.players) && Number.isInteger(entry.maxPlayers)
        ? ` (${entry.players}/${entry.maxPlayers})` : '';
      const players = element('span', count);
      const join = button('Войти'); roomButtons.push(join);
      join.addEventListener('click', () => run('Подключение к комнате…', async (active) => {
        const {group: company, player: nickname} = checkedValues(false);
        if (company !== listedGroup) { const error = new Error('Обновите список комнат для нового кода.'); error.isValidation = true; throw error; }
        await adapter.join({group: company, player: nickname, roomId: entry.id});
        if (!active()) return;
        joined = true; status.textContent = 'Вы вошли в комнату. Подключение к игре ещё не проверено.';
      }));
      item.append(name, players, join); list.append(item);
    }
    if (roomButtons.length === 0) list.append(element('li', 'Подходящих комнат пока нет.'));
  }
  refresh.addEventListener('click', () => run('Ищем комнаты…', async (active) => {
    const {group: company, player: nickname} = checkedValues(false);
    const rooms = await adapter.list({group: company, player: nickname});
    if (!active()) return;
    renderRooms(rooms, company); status.textContent = 'Список комнат обновлён.';
  }));
  create.addEventListener('click', () => run('Создаём комнату…', async (active) => {
    const data = checkedValues(true);
    await adapter.create(data);
    if (!active()) return;
    joined = true; status.textContent = 'Комната создана. Запуск игры ещё не подключён.';
  }));
  leave.addEventListener('click', () => run('Выходим из комнаты…', async (active) => {
    await adapter.leave();
    if (!active()) return;
    joined = false; status.textContent = 'Вы вышли из комнаты.';
  }));
  applyState();
  return {destroy() { destroyed = true; operation++; section.remove(); }};
}
