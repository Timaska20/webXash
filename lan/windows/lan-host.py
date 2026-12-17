#!/usr/bin/env python3
"""Experimental WebXash LAN host; requires Python 3 on Windows."""
import argparse
import ipaddress
import os
from pathlib import Path
import socket
import subprocess
import sys
import time

ROOT = Path(__file__).resolve().parent
RUNTIME = ROOT / 'runtime'
NETWORKS = tuple(ipaddress.ip_network(s) for s in ('10.0.0.0/8', '172.16.0.0/12', '192.168.0.0/16'))
QUERY = b'\xff\xff\xff\xffTSource Engine Query\x00'


def private_ipv4(value):
    try:
        addr = ipaddress.IPv4Address(value)
    except ipaddress.AddressValueError:
        raise ValueError('Укажите IPv4, например 192.168.1.20') from None
    if not any(addr in net for net in NETWORKS):
        raise ValueError('Нужен адрес локальной сети: 192.168.x.x, 10.x.x.x или 172.16–31.x.x')
    return str(addr)


def validate_data(path):
    path = Path(path).expanduser().resolve()
    if not (path / 'valve').is_dir() or not (path / 'cstrike' / 'maps' / 'de_dust2.bsp').is_file():
        raise ValueError('Нужна папка с подпапками valve и cstrike/maps/de_dust2.bsp')
    return path


def check_bind(ip, port, kind):
    with socket.socket(socket.AF_INET, kind) as sock:
        if os.name == 'nt':
            sock.setsockopt(socket.SOL_SOCKET, socket.SO_EXCLUSIVEADDRUSE, 1)
        sock.bind((ip, port))


def wait_server(process, timeout=45):
    deadline = time.monotonic() + timeout
    with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as sock:
        sock.settimeout(0.5)
        while time.monotonic() < deadline:
            if process.poll() is not None:
                raise RuntimeError(f'Игровой сервер завершился с кодом {process.returncode}')
            try:
                sock.sendto(QUERY, ('127.0.0.1', 27015))
                data, peer = sock.recvfrom(4096)
                if peer == ('127.0.0.1', 27015) and data.startswith(b'\xff\xff\xff\xffI'):
                    return
            except socket.timeout:
                pass
    raise RuntimeError('Сервер не ответил за 45 секунд; проверьте сообщения выше')


def verify_server_socket(pid):
    """Reject a server bound to any interface other than loopback."""
    result = subprocess.run(['netstat', '-ano', '-p', 'UDP'], capture_output=True, text=True, check=True)
    matches = []
    for line in result.stdout.splitlines():
        fields = line.split()
        if len(fields) >= 4 and fields[0].upper() == 'UDP' and fields[-1] == str(pid):
            address = fields[1]
            if address.rsplit(':', 1)[-1] == '27015':
                matches.append(address)
    if not matches or any(x != '127.0.0.1:27015' for x in matches):
        raise RuntimeError('Нельзя подтвердить локальный адрес сервера UDP: ' + repr(matches))


def guessed_ips():
    ips = set()
    try:
        for entry in socket.getaddrinfo(socket.gethostname(), None, socket.AF_INET):
            try:
                ips.add(private_ipv4(entry[4][0]))
            except ValueError:
                pass
    except OSError:
        pass
    return sorted(ips)


def main():
    parser = argparse.ArgumentParser(description='Экспериментальный LAN-сервер WebXash')
    parser.add_argument('--game-dir', help='Папка с valve и cstrike')
    parser.add_argument('--ip', help='IPv4 этого компьютера в локальной сети')
    args = parser.parse_args()
    if os.name != 'nt':
        raise RuntimeError('Этот комплект предназначен для Windows')
    for path in (RUNTIME / 'xash.exe', RUNTIME / 'xash_ded.dll', RUNTIME / 'cstrike/dlls/mp_amd64.dll', ROOT / 'bridge.exe'):
        if not path.is_file():
            raise RuntimeError(f'В комплекте отсутствует файл: {path}')
    game = validate_data(args.game_dir or input('Путь к папке xash с valve и cstrike: ').strip().strip('"'))
    guesses = guessed_ips()
    if guesses:
        print('Возможные адреса этого ПК:', ', '.join(guesses))
    ip = private_ipv4(args.ip or input('IPv4 этого ПК в локальной сети: ').strip())
    check_bind(ip, 27016, socket.SOCK_STREAM)
    check_bind(ip, 27018, socket.SOCK_DGRAM)
    check_bind('127.0.0.1', 27015, socket.SOCK_DGRAM)
    env = os.environ.copy()
    env['XASH3D_BASEDIR'] = str(RUNTIME)
    command = [str(RUNTIME / 'xash.exe'), '-dedicated', '-game', 'cstrike', '-rodir', str(game),
               '-ip', '127.0.0.1', '-noip6', '-port', '27015', '+maxplayers', '8', '+map', 'de_dust2']
    processes = []
    try:
        print('Запускаю сервер de_dust2...', flush=True)
        server = subprocess.Popen(command, cwd=RUNTIME, env=env, stdin=subprocess.DEVNULL)
        processes.append(server)
        wait_server(server)
        verify_server_socket(server.pid)
        bridge = subprocess.Popen([str(ROOT / 'bridge.exe'), '--listen', f'{ip}:27016',
                                   '--ice-port', '27018', '--target', '127.0.0.1:27015',
                                   '--origin', 'https://timaska20.github.io'], cwd=ROOT, stdin=subprocess.DEVNULL)
        processes.append(bridge)
        time.sleep(2)
        if bridge.poll() is not None:
            raise RuntimeError(f'Сетевой мост завершился с кодом {bridge.returncode}')
        print('\nСервер запущен. На каждом ПК откройте https://timaska20.github.io/webXash/', flush=True)
        print(f'Адрес Multiplayer IP: {ip}:27016', flush=True)
        print('Launch Options: +connect 127.0.0.1:8080', flush=True)
        print('Для остановки нажмите Ctrl+C в этом окне. Только доверенная локальная сеть.\n', flush=True)
        while True:
            if server.poll() is not None or bridge.poll() is not None:
                raise RuntimeError('Один из процессов завершился; сервер остановлен')
            time.sleep(1)
    finally:
        for process in reversed(processes):
            if process.poll() is None:
                process.terminate()
        for process in reversed(processes):
            try:
                process.wait(timeout=5)
            except subprocess.TimeoutExpired:
                process.kill()
                process.wait()


if __name__ == '__main__':
    try:
        main()
    except KeyboardInterrupt:
        print('\nСервер остановлен.')
    except (OSError, RuntimeError, ValueError, subprocess.SubprocessError) as exc:
        print(f'Ошибка: {exc}', file=sys.stderr)
        sys.exit(1)
