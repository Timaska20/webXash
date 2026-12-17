import importlib.util
from pathlib import Path
import os
import socket
import tempfile
import unittest

spec = importlib.util.spec_from_file_location('host', Path(__file__).with_name('lan-host.py'))
host = importlib.util.module_from_spec(spec)
spec.loader.exec_module(host)

class ValidationTests(unittest.TestCase):
    def test_private_address_only(self):
        for value in ('192.168.1.2', '10.0.0.8', '172.31.0.1'):
            self.assertEqual(host.private_ipv4(value), value)
        for value in ('127.0.0.1', '0.0.0.0', '8.8.8.8', '169.254.1.1', '172.32.1.1'):
            with self.assertRaises(ValueError):
                host.private_ipv4(value)

    def test_game_directory_must_contain_real_map_and_valve(self):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory)
            with self.assertRaises(ValueError):
                host.validate_data(path)
            (path / 'valve').mkdir()
            (path / 'cstrike/maps').mkdir(parents=True)
            (path / 'cstrike/maps/de_dust2.bsp').touch()
            self.assertEqual(host.validate_data(path), path.resolve())

    @unittest.skipUnless(os.name == 'nt', 'Windows netstat check')
    def test_windows_udp_socket_belongs_to_process_on_loopback(self):
        with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as sock:
            sock.bind(('127.0.0.1', 27015))
            host.verify_server_socket(os.getpid())

if __name__ == '__main__':
    unittest.main()
