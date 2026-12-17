// Isolated prototype: no game starts until the existing resource picker is used.
export function appendRoomLaunchArgs(options, args, session, player) {
  if (!session) return args;
  if (options.selectedGame?.name !== 'Counter-Strike') throw new Error('Выберите Counter-Strike перед запуском комнаты.');
  const oldConnect = '+connect 127.0.0.1:8080';
  const launch = options.launchOptions?.trim() || '';
  if ((launch && launch !== oldConnect) || (options.selectedLocalFolder && options.selectedLocalFolder.toLowerCase() !== 'cstrike')) throw new Error('Очистите Launch Options и выберите папку игры cstrike.');
  if (launch === oldConnect) {
    const indexes = args.flatMap((value, i) => value === '+connect' && args[i + 1] === '127.0.0.1:8080' ? [i] : []);
    if (indexes.length !== 1) throw new Error('Не удалось безопасно обновить старые настройки подключения.');
    args.splice(indexes[0], 2);
  }
  if (!/^[A-Za-z0-9_-]{1,24}$/.test(player || '')) throw new Error('Укажите корректное имя игрока.');
  if (session.role === 'host') args.push('+name', player, '+maxplayers', '4', '+map', 'de_dust2');
  else if (session.role === 'guest') args.push('+name', player, '+connect', '10.253.0.1:27015');
  else throw new Error('Неизвестный тип комнаты.');
  return args;
}
