import asyncio
import base64
import json
import io
import os
import socket
import struct
import unittest
from unittest.mock import patch

from rooms import ORIGIN, Server, private_ipv4, run


async def connect(port, origin=ORIGIN, extra=""):
    reader, writer = await asyncio.open_connection('127.0.0.1', port)
    key = base64.b64encode(os.urandom(16)).decode()
    writer.write((f'GET /ws HTTP/1.1\r\nHost: localhost\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: {key}\r\nSec-WebSocket-Version: 13\r\nOrigin: {origin}\r\n{extra}\r\n').encode())
    await writer.drain()
    response = await reader.readuntil(b'\r\n\r\n')
    return reader, writer, response


async def send(writer, obj):
    data = json.dumps(obj).encode()
    assert len(data) < 126
    mask = b'abcd'
    writer.write(bytes([129, 128 | len(data)]) + mask + bytes(b ^ mask[i % 4] for i, b in enumerate(data)))
    await writer.drain()


async def recv(reader):
    head = await asyncio.wait_for(reader.readexactly(2), 2)
    assert head[0] == 129
    length = head[1]
    if length == 126:
        length = struct.unpack('!H', await reader.readexactly(2))[0]
    elif length == 127:
        length = struct.unpack('!Q', await reader.readexactly(8))[0]
    return json.loads(await reader.readexactly(length))


class RoomsTest(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        self.service = Server()
        self.server = await asyncio.start_server(self.service.handle, '127.0.0.1', 0)
        self.port = self.server.sockets[0].getsockname()[1]
        self.writers = []

    async def asyncTearDown(self):
        for w in self.writers:
            w.close()
            await w.wait_closed()
        self.server.close()
        await self.server.wait_closed()

    async def client(self, origin=ORIGIN):
        r, w, response = await connect(self.port, origin)
        self.writers.append(w)
        return r, w, response

    async def test_public_room_signaling_and_cleanup(self):
        hr, hw, resp = await self.client()
        self.assertIn(b'101 Switching Protocols', resp)
        await send(hw, {'type': 'create', 'name': 'Друзья'})
        room = (await recv(hr))['room']
        lr, lw, _ = await self.client()
        await send(lw, {'type': 'list'})
        self.assertEqual((await recv(lr))['rooms'][0]['room'], room)
        gr, gw, _ = await self.client()
        await send(gw, {'type': 'join', 'room': room})
        peer = (await recv(gr))['peer']
        self.assertEqual((await recv(hr))['peer'], peer)
        await send(hw, {'type': 'offer', 'peer': peer, 'payload': {'sdp': 'hello'}})
        self.assertEqual((await recv(gr))['payload']['sdp'], 'hello')
        await send(gw, {'type': 'answer', 'peer': 'spoof', 'payload': {'sdp': 'yes'}})
        self.assertEqual((await recv(hr))['peer'], peer)
        gw.close()
        await gw.wait_closed()
        self.assertEqual((await recv(hr))['type'], 'peer-left')
        hw.close()
        await hw.wait_closed()
        await asyncio.sleep(0.05)
        self.assertFalse(self.service.rooms)

    async def test_bad_origin_rejected_and_no_forwarded_ip_trust(self):
        _, _, response = await self.client('https://evil.example')
        self.assertIn(b'403 Forbidden', response)
        r, w, response = await connect(self.port, extra='X-Real-IP: 192.0.2.100\r\n')
        self.writers.append(w)
        self.assertIn(b'101 Switching Protocols', response)
        self.assertIn('127.0.0.1', self.service.ips)
        self.assertNotIn('192.0.2.100', self.service.ips)

    async def test_unmasked_websocket_rejected(self):
        r, w, _ = await self.client()
        w.write(b'\x81\x02{}')
        await w.drain()
        self.assertEqual(await asyncio.wait_for(r.read(), 2), b'')

    async def test_partial_frame_times_out(self):
        with patch('rooms.FRAME_TIMEOUT', 0.1):
            r, w, _ = await self.client()
            # Header claims a masked 126-byte frame but never sends length.
            w.write(b'\x81\xfe')
            await w.drain()
            self.assertEqual(await asyncio.wait_for(r.read(), 1), b'')

    async def test_fragmented_message_times_out(self):
        with patch('rooms.FRAME_TIMEOUT', 0.1):
            r, w, _ = await self.client()
            # Start a valid masked fragment but never finish the message.
            w.write(b'\x01\x80abcd')
            await w.drain()
            self.assertEqual(await asyncio.wait_for(r.read(), 1), b'')

    async def test_empty_and_invalid_rooms(self):
        r, w, _ = await self.client()
        await send(w, {'type': 'list'})
        self.assertEqual((await recv(r))['rooms'], [])
        r, w, _ = await self.client()
        await send(w, {'type': 'join', 'room': 'x'})
        self.assertEqual((await recv(r))['type'], 'unavailable')

    async def test_room_full(self):
        hr, hw, _ = await self.client()
        await send(hw, {'type': 'create', 'name': 'test'})
        rid = (await recv(hr))['room']
        for _ in range(3):
            gr, gw, _ = await self.client()
            await send(gw, {'type': 'join', 'room': rid})
            self.assertEqual((await recv(gr))['type'], 'joined')
            await recv(hr)
        gr, gw, _ = await self.client()
        await send(gw, {'type': 'join', 'room': rid})
        self.assertEqual((await recv(gr))['type'], 'unavailable')


class RunTest(unittest.IsolatedAsyncioTestCase):
    async def test_run_binds_exclusive_socket_and_releases_on_cancel(self):
        actual_start_server = asyncio.start_server
        started = asyncio.Event()
        captured = []

        async def capture_server(*args, **kwargs):
            server = await actual_start_server(*args, **kwargs)
            captured.append(server)
            started.set()
            return server

        with patch('rooms.asyncio.start_server', capture_server):
            task = asyncio.create_task(run('127.0.0.1', 0))
            try:
                await asyncio.wait_for(started.wait(), 3)
                server = captured[0]
                self.assertTrue(server.is_serving())
                sock = server.sockets[0]
                address = sock.getsockname()
                self.assertEqual(address[0], '127.0.0.1')
                if hasattr(socket, 'SO_EXCLUSIVEADDRUSE'):
                    self.assertEqual(sock.getsockopt(socket.SOL_SOCKET, socket.SO_EXCLUSIVEADDRUSE), 1)
            finally:
                task.cancel()
                with self.assertRaises(asyncio.CancelledError):
                    await task
        with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as check:
            check.bind(address)


class LegacyConsoleTest(unittest.IsolatedAsyncioTestCase):
    async def test_run_prints_url_on_cp1252_stdout(self):
        actual_start_server = asyncio.start_server
        started = asyncio.Event()
        async def capture_server(*args, **kwargs):
            server = await actual_start_server(*args, **kwargs)
            started.set()
            return server
        buffer = io.BytesIO()
        console = io.TextIOWrapper(buffer, encoding='cp1252', errors='strict')
        with patch('sys.stdout', console), patch('rooms.asyncio.start_server', capture_server):
            task = asyncio.create_task(run('127.0.0.1', 0))
            try:
                await asyncio.wait_for(started.wait(), 3)
                # run() prints after start_server returns.
                await asyncio.sleep(0)
                self.assertFalse(task.done())
            finally:
                task.cancel()
                with self.assertRaises(asyncio.CancelledError):
                    await task
            console.flush()
            output = buffer.getvalue().decode('cp1252')
            self.assertIn('ws://127.0.0.1:0/ws', output)
            self.assertIn('https://timaska20.github.io/webXash/#lan=127.0.0.1:0', output)
        console.close()


class AddressTest(unittest.TestCase):
    def test_private_ipv4_only(self):
        for addr in ('10.1.2.3', '172.16.1.1', '172.31.255.254', '192.168.2.5'):
            self.assertEqual(private_ipv4(addr), addr)
        for addr in ('0.0.0.0', '127.0.0.1', '8.8.8.8', '172.32.1.1', '169.254.1.2', '::1', 'localhost'):
            with self.assertRaises(Exception):
                private_ipv4(addr)


if __name__ == '__main__':
    unittest.main()
