/* Experimental public room list. Data is rendered as text, never HTML. */
export function mountRooms(root, adapter) {
  const doc = root.ownerDocument;
  const element = (tag, text, cls) => {
    const el = doc.createElement(tag);
    if (text !== undefined) el.textContent = String(text);
    if (cls) el.className = cls;
    return el;
  };
  const section = element('section', undefined, 'webxash-rooms');
  const playerLabel = element('label', 'Ваше имя');
  const player = element('input'); player.autocomplete = 'nickname'; player.maxLength = 24;
  player.placeholder = 'Латинские буквы, цифры, _ и -'; playerLabel.append(player);
  const roomLabel = element('label', 'Название новой комнаты');
  const room = element('input'); room.autocomplete = 'off'; room.maxLength = 128;
  room.placeholder = 'Например, Вечерняя игра'; roomLabel.append(room);
  const controls = element('div', undefined, 'webxash-rooms-controls');
  const button = text => { const b = element('button', text); b.type = 'button'; return b; };
  const refresh = button('Обновить'), create = button('Создать комнату'), leave = button('Покинуть комнату');
  leave.hidden = true; controls.append(refresh, create, leave);
  const status = element('p', 'Загрузка списка комнат…');
  status.setAttribute('role','status'); status.setAttribute('aria-live','polite');
  const list = element('ul', undefined, 'webxash-rooms-list');
  section.append(element('h2','Игра с друзьями'), element('p','Комнаты доступны участникам, подключённым к этому серверу в локальной сети.'), playerLabel, roomLabel, controls, status, list);
  root.append(section);
  let busy=false, joined=false, destroyed=false, lost=false, operation=0, roomButtons=[];
  function applyState() {
    const locked=busy||joined||destroyed||lost;
    player.disabled=room.disabled=refresh.disabled=create.disabled=locked;
    leave.disabled=busy||!joined||destroyed||lost; leave.hidden=!joined;
    for (const b of roomButtons) b.disabled=locked;
  }
  const onRoomLost = () => { if (destroyed) return; joined=false; busy=false; lost=true; operation++; status.textContent='Связь с комнатой потеряна. Обновите страницу и попробуйте снова.'; applyState(); };
  doc.defaultView?.addEventListener('webxash-room-lost',onRoomLost);
  function values(needsRoom) {
    const nickname=player.value.trim(), name=room.value.trim();
    if (!/^[A-Za-z0-9_-]{1,24}$/.test(nickname)) throw new Error('Имя игрока: до 24 латинских букв, цифр, дефисов или подчёркиваний.');
    if (needsRoom && !name) throw new Error('Введите название комнаты.');
    if (needsRoom && (Array.from(name).length>64 || new TextEncoder().encode(name).length>256 || /[\x00-\x1f\x7f-\x9f]/.test(name))) throw new Error('Название комнаты слишком длинное или содержит недопустимые символы.');
    return {player:nickname,name};
  }
  function checkedValues(needsRoom) { try {return values(needsRoom);} catch(error) {error.isValidation=true; throw error;} }
  async function run(label,action) {
    if(busy||destroyed||lost) return;
    const seq=++operation; busy=true; status.textContent=label; applyState();
    try { await action(()=>!destroyed&&!lost&&operation===seq); }
    catch(error) { if(!destroyed&&operation===seq) status.textContent=error?.isValidation?error.message:(label==='Ищем комнаты…'?'Не удалось подключиться к серверу комнат. Проверьте адрес, доступ к локальной сети в браузере и брандмауэр. Чтобы изменить адрес, обновите страницу. Обычную игру можно запустить.':'Не удалось выполнить действие. Проверьте соединение и попробуйте снова.'); }
    finally { if(!destroyed&&operation===seq) {busy=false;applyState();} }
  }
  function renderRooms(rooms) {
    list.replaceChildren(); roomButtons=[];
    if(!Array.isArray(rooms)||rooms.length===0){list.append(element('li','Комнат пока нет. Можно создать свою.'));return;}
    for(const entry of rooms.slice(0,100)) {
      if(!entry||typeof entry.id!=='string'||typeof entry.name!=='string'||entry.id.length>256) continue;
      const item=element('li'), name=element('span',Array.from(entry.name).slice(0,64).join(''));
      const count=Number.isInteger(entry.players)&&Number.isInteger(entry.maxPlayers)?` (${entry.players}/${entry.maxPlayers})`:'';
      const join=button('Войти');roomButtons.push(join);
      join.addEventListener('click',()=>run('Подключение к комнате…',async active=>{
        const {player}=checkedValues(false); await adapter.join({player,roomId:entry.id});
        if(active()){joined=true;status.textContent='Связь с ведущим установлена. Выберите Counter-Strike и загрузите ресурсы. Если ведущий ещё не загрузил карту, попробуйте подключиться снова.';}
      }));
      item.append(name,element('span',count),join);list.append(item);
    }
    if(!roomButtons.length)list.append(element('li','Подходящих комнат пока нет.'));
  }
  const loadRooms=()=>run('Ищем комнаты…',async active=>{
    const rooms=await adapter.list();if(active()){renderRooms(rooms);status.textContent='Список комнат обновлён.';}
  });
  refresh.addEventListener('click',loadRooms);
  create.addEventListener('click',()=>run('Создаём комнату…',async active=>{
    const data=checkedValues(true);await adapter.create(data);
    if(active()){joined=true;status.textContent='Комната создана. Выберите Counter-Strike, загрузите ресурсы и дождитесь запуска карты, прежде чем приглашать друзей.';}
  }));
  leave.addEventListener('click',()=>run('Выходим из комнаты…',async active=>{
    await adapter.leave();if(active()){joined=false;status.textContent='Вы вышли из комнаты.';}
  }));
  applyState();
  queueMicrotask(loadRooms);
  return {destroy(){destroyed=true;operation++;doc.defaultView?.removeEventListener('webxash-room-lost',onRoomLost);section.remove();}};
}
