#!/usr/bin/env python3
"""WebXash LAN signaling; Python 3.9+, standard library only."""
import argparse
import asyncio
import base64
import hashlib
import ipaddress
import json
import secrets
import socket
import struct
import sys
import time
import unicodedata

ORIGIN = 'https://timaska20.github.io'
MAX_MESSAGE = 65536
MAX_GUESTS = 3
MAX_CONNECTIONS = 256
MAX_PER_IP = 16
MAX_TRACKED = 4096
MAX_ROOMS = 100
IDLE = 75
FRAME_TIMEOUT = 10
LIFETIME = 4 * 3600
GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11'
NETWORKS = tuple(ipaddress.ip_network(n) for n in ('10.0.0.0/8', '172.16.0.0/12', '192.168.0.0/16'))


def safe_print(*values, **kwargs):
    # Preserve addresses and URLs when a Windows console uses a legacy code page.
    stream = kwargs.get('file') or sys.stdout
    encoding = getattr(stream, 'encoding', None) or 'utf-8'
    values = tuple(str(value).encode(encoding, errors='backslashreplace').decode(encoding)
                   for value in values)
    print(*values, **kwargs)


def configure_console():
    # argparse also writes Russian error messages directly to stderr.
    for stream in (sys.stdout, sys.stderr):
        reconfigure = getattr(stream, 'reconfigure', None)
        if reconfigure:
            try:
                reconfigure(errors='backslashreplace')
            except (OSError, ValueError):
                pass


def private_ipv4(s):
    try:
        ip = ipaddress.IPv4Address(s)
    except ValueError:
        raise argparse.ArgumentTypeError('Укажите IPv4-адрес в локальной сети, например 192.168.1.10')
    if not any(ip in net for net in NETWORKS):
        raise argparse.ArgumentTypeError('Допустимы только адреса RFC1918: 10.x, 172.16–31.x или 192.168.x')
    return str(ip)


def valid_id(s):
    return isinstance(s, str) and len(s) == 32 and all(c in '0123456789abcdef' for c in s)


def valid_name(s):
    return (isinstance(s, str) and 0 < len(s) <= 64 and len(s.encode('utf-8')) <= 256
            and not any(unicodedata.category(c) == 'Cc' for c in s))


class ProtocolError(Exception):
    pass


class Client:
    def __init__(self, reader, writer):
        self.reader, self.writer = reader, writer
        self.lock = asyncio.Lock()
        self.closed = False

    async def frame(self, opcode, data=b''):
        if self.closed:
            raise ConnectionError('closed')
        size = len(data)
        head = bytes((0x80 | opcode, size)) if size < 126 else bytes((0x80 | opcode, 126)) + struct.pack('!H', size) if size < 65536 else bytes((0x80 | opcode, 127)) + struct.pack('!Q', size)
        async with self.lock:
            self.writer.write(head + data)
            await asyncio.wait_for(self.writer.drain(), 5)

    async def send(self, **msg):
        await self.frame(1, json.dumps(msg, ensure_ascii=False, separators=(',', ':')).encode())

    async def recv(self):
        parts = []
        current = None
        size = 0
        fragment_deadline = None
        while True:
            now = time.monotonic()
            wait = min(IDLE, fragment_deadline - now) if fragment_deadline else IDLE
            hdr = await asyncio.wait_for(self.reader.readexactly(2), max(0, wait))
            frame_deadline = time.monotonic() + FRAME_TIMEOUT
            if fragment_deadline:
                frame_deadline = min(frame_deadline, fragment_deadline)

            async def read_frame_bytes(length):
                return await asyncio.wait_for(self.reader.readexactly(length), max(0, frame_deadline - time.monotonic()))

            fin, rsv, opcode, masked, length = bool(hdr[0] & 128), hdr[0] & 112, hdr[0] & 15, bool(hdr[1] & 128), hdr[1] & 127
            if rsv or not masked:
                raise ProtocolError('invalid frame')
            if length == 126:
                length = struct.unpack('!H', await read_frame_bytes(2))[0]
                if length < 126:
                    raise ProtocolError('nonminimal length')
            elif length == 127:
                length = struct.unpack('!Q', await read_frame_bytes(8))[0]
                if length < 65536:
                    raise ProtocolError('nonminimal length')
            if length > MAX_MESSAGE or size + length > MAX_MESSAGE:
                raise ProtocolError('frame too large')
            if opcode >= 8 and (not fin or length > 125):
                raise ProtocolError('invalid control frame')
            mask = await read_frame_bytes(4)
            data = await read_frame_bytes(length)
            data = bytes(x ^ mask[i % 4] for i, x in enumerate(data))
            if opcode == 8:
                raise EOFError()
            if opcode == 9:
                await self.frame(10, data)
                continue
            if opcode == 10:
                continue
            if opcode == 1 and current is None:
                current = opcode
                if not fin:
                    fragment_deadline = frame_deadline
            elif opcode != 0 or current is None:
                raise ProtocolError('invalid fragment')
            parts.append(data)
            size += length
            if fin:
                obj = json.loads(b''.join(parts).decode('utf-8'))
                if not isinstance(obj, dict):
                    raise ProtocolError('expected object')
                return obj

    def close(self):
        if not self.closed:
            self.closed = True
            self.writer.close()


class Server:
    def __init__(self):
        self.rooms = {}
        self.connections = 0
        self.ips = {}

    def acquire(self, ip):
        now = time.monotonic()
        if ip not in self.ips:
            self.ips = {k: v for k, v in self.ips.items() if v['active'] or now - v['seen'] < 600}
            if len(self.ips) >= MAX_TRACKED:
                return False
            self.ips[ip] = {'active': 0, 'tokens': 6.0, 'updated': now, 'seen': now}
        q = self.ips[ip]
        if q['active'] >= MAX_PER_IP or self.connections >= MAX_CONNECTIONS:
            return False
        q['active'] += 1
        q['seen'] = now
        self.connections += 1
        return True

    def release(self, ip):
        self.ips[ip]['active'] -= 1
        self.ips[ip]['seen'] = time.monotonic()
        self.connections -= 1

    def allow_create(self, ip):
        q = self.ips[ip]
        now = time.monotonic()
        q['tokens'] = min(6.0, q['tokens'] + (now - q['updated']) / 15)
        q['updated'] = now
        if q['tokens'] < 1:
            return False
        q['tokens'] -= 1
        return True

    async def http_error(self, writer, status):
        writer.write(('HTTP/1.1 ' + status + '\r\nContent-Length: 0\r\nConnection: close\r\n\r\n').encode())
        await writer.drain()

    async def handle(self, reader, writer):
        addr = writer.get_extra_info('peername')
        ip = addr[0] if addr else ''
        c = None
        acquired = False
        room = None
        room_id = peer = None
        ping = expiry = None
        try:
            if not self.acquire(ip):
                await self.http_error(writer, '429 Too Many Requests')
                return
            acquired = True
            raw = await asyncio.wait_for(reader.readuntil(b'\r\n\r\n'), 5)
            if len(raw) > 8192:
                raise ProtocolError('header too long')
            lines = raw.decode('ascii').split('\r\n')
            if lines[0] != 'GET /ws HTTP/1.1':
                await self.http_error(writer, '404 Not Found')
                return
            headers = {}
            for line in lines[1:]:
                if not line:
                    continue
                key, value = line.split(':', 1)
                key = key.strip().lower()
                if key in headers:
                    raise ProtocolError('duplicate header')
                headers[key] = value.strip()
            if headers.get('origin') != ORIGIN:
                await self.http_error(writer, '403 Forbidden')
                return
            if (headers.get('upgrade', '').lower() != 'websocket' or
                    'upgrade' not in [x.strip().lower() for x in headers.get('connection', '').split(',')] or
                    headers.get('sec-websocket-version') != '13'):
                raise ProtocolError('invalid upgrade')
            key = headers.get('sec-websocket-key', '')
            if len(base64.b64decode(key, validate=True)) != 16:
                raise ProtocolError('invalid key')
            accept = base64.b64encode(hashlib.sha1((key + GUID).encode()).digest()).decode()
            writer.write(('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ' + accept + '\r\n\r\n').encode())
            await writer.drain()
            c = Client(reader, writer)
            init = await asyncio.wait_for(c.recv(), 10)
            group = init.get('group', '')
            if not isinstance(group, str) or (group and not valid_id(group)):
                await c.send(type='unavailable')
                return
            if init.get('type') == 'list':
                rooms = [{'room': rid, 'name': rm['name'], 'players': 1 + len(rm['guests']), 'maxPlayers': 4}
                         for rid, rm in self.rooms.items() if rm['group'] == group]
                await c.send(type='rooms', rooms=rooms)
                return
            if init.get('type') == 'create':
                name = init.get('name', '') or ('Комната' if not group else '')
                if not self.allow_create(ip) or not valid_name(name) or len(self.rooms) >= MAX_ROOMS:
                    await c.send(type='unavailable')
                    return
                room_id = secrets.token_hex(16)
                room = {'host': c, 'guests': {}, 'name': name, 'group': group}
                self.rooms[room_id] = room
                expiry = asyncio.create_task(self.expire(room_id, room))
                await c.send(type='created', room=room_id)
            elif init.get('type') == 'join':
                room_id = init.get('room')
                room = self.rooms.get(room_id) if valid_id(room_id) else None
                if room is None or len(room['guests']) >= MAX_GUESTS:
                    await c.send(type='unavailable')
                    return
                peer = secrets.token_hex(16)
                room['guests'][peer] = c
                await c.send(type='joined', peer=peer)
                await room['host'].send(type='peer-joined', peer=peer)
            else:
                return
            ping = asyncio.create_task(self.ping(c))
            tokens, last = 80.0, time.monotonic()
            while True:
                m = await c.recv()
                now = time.monotonic()
                tokens = min(80.0, tokens + (now - last) * 40)
                last = now
                if tokens < 1 or m.get('type') not in ('offer', 'answer', 'candidate') or not isinstance(m.get('payload'), dict):
                    return
                tokens -= 1
                dest_peer = peer if peer else m.get('peer')
                if not isinstance(dest_peer, str):
                    return
                dst = room['host'] if peer else room['guests'].get(dest_peer)
                if not dst:
                    return
                await dst.send(type=m['type'], peer=dest_peer, payload=m['payload'])
        except (OSError, EOFError, ValueError, UnicodeError, ConnectionError, asyncio.TimeoutError, asyncio.IncompleteReadError, asyncio.LimitOverrunError, ProtocolError):
            pass
        finally:
            if ping:
                ping.cancel()
            if expiry:
                expiry.cancel()
            if room and room_id:
                if peer:
                    if room['guests'].pop(peer, None) is c:
                        try:
                            await room['host'].send(type='peer-left', peer=peer)
                        except (OSError, asyncio.TimeoutError, ConnectionError):
                            pass
                elif self.rooms.get(room_id) is room:
                    del self.rooms[room_id]
                    for guest in room['guests'].values():
                        guest.close()
            if c:
                c.close()
            else:
                writer.close()
            if acquired:
                self.release(ip)

    async def expire(self, rid, room):
        await asyncio.sleep(LIFETIME)
        if self.rooms.get(rid) is room:
            room['host'].close()

    async def ping(self, client):
        try:
            while True:
                await asyncio.sleep(20)
                await client.frame(9)
        except (OSError, asyncio.TimeoutError, ConnectionError):
            client.close()


async def run(host, port):
    service = Server()
    sock = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
    try:
        # Prevent another process from sharing this port on Windows.
        if hasattr(socket, 'SO_EXCLUSIVEADDRUSE'):
            sock.setsockopt(socket.SOL_SOCKET, socket.SO_EXCLUSIVEADDRUSE, 1)
        sock.bind((host, port))
        sock.listen(socket.SOMAXCONN)
        sock.setblocking(False)
        server = await asyncio.start_server(service.handle, sock=sock, limit=8193)
    except BaseException:
        sock.close()
        raise
    safe_print(f'Список комнат запущен: ws://{host}:{port}/ws', flush=True)
    safe_print(f'Ссылка для друзей: https://timaska20.github.io/webXash/#lan={host}:{port}', flush=True)
    safe_print('Оставьте это окно открытым. Для остановки нажмите Ctrl+C.', flush=True)
    async with server:
        await server.serve_forever()


def choose_ip():
    candidates = set()
    try:
        for item in socket.getaddrinfo(socket.gethostname(), None, socket.AF_INET):
            try:
                candidates.add(private_ipv4(item[4][0]))
            except argparse.ArgumentTypeError:
                pass
    except OSError:
        pass
    # Connect only selects a route locally; no network packets are sent.
    try:
        with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as sock:
            sock.connect(('192.168.1.1', 9))
            candidates.add(private_ipv4(sock.getsockname()[0]))
    except (OSError, argparse.ArgumentTypeError):
        pass
    candidates = sorted(candidates)
    if not candidates:
        raise ValueError('Не найден IPv4. Запустите с --ip <адрес> и проверьте ipconfig.')
    if len(candidates) == 1:
        safe_print('Найден локальный адрес:', candidates[0], flush=True)
        return candidates[0]
    safe_print('Выберите IPv4-адрес той сети, в которой находятся игроки:')
    for i, ip in enumerate(candidates, 1):
        safe_print(f'{i}. {ip}')
    while True:
        safe_print('Номер: ', end='', flush=True)
        selection = input().strip()
        if selection.isdigit() and 1 <= int(selection) <= len(candidates):
            return candidates[int(selection) - 1]
        safe_print('Введите номер из списка.')


def main():
    configure_console()
    parser = argparse.ArgumentParser(description='Сервис комнат WebXash для локальной сети')
    parser.add_argument('--ip', type=private_ipv4, help='IPv4-адрес этого компьютера в локальной сети')
    parser.add_argument('--port', type=int, default=27100, help='порт (по умолчанию 27100)')
    args = parser.parse_args()
    if not 1 <= args.port <= 65535:
        parser.error('Порт должен быть от 1 до 65535')
    try:
        host = args.ip or choose_ip()
        asyncio.run(run(host, args.port))
    except KeyboardInterrupt:
        safe_print('\nСервер остановлен.')
    except (OSError, ValueError, EOFError) as e:
        parser.exit(1, f'Не удалось запустить сервер: {e}\nПроверьте IP этого ПК и доступность порта.\n')


if __name__ == '__main__':
    main()
