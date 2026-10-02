import tempfile
import unittest
from pathlib import Path
from host_agent import collect, ip_allowed, parse_allowed_networks


class HostAgentTest(unittest.TestCase):
    def test_guest_time_is_not_double_counted_and_missing_filesystem_is_unknown(self):
        with tempfile.TemporaryDirectory() as directory:
            proc = Path(directory)
            (proc / 'stat').write_text('cpu 100 10 20 400 30 5 4 1 90 8\n')
            boot = proc / 'sys/kernel/random/boot_id'
            boot.parent.mkdir(parents=True)
            boot.write_text('boot-id\n')
            result = collect(proc, ('/path-that-does-not-exist-anvilonix-test',))
            self.assertEqual(result['cpuTotal'], 570)
            self.assertEqual(result['cpuIdle'], 430)
            self.assertEqual(result['bootId'], 'boot-id')
            self.assertIsNone(result['filesystems'][0]['used'])


class AllowedIpsTest(unittest.TestCase):
    def test_empty_allowlist_permits_everything(self):
        self.assertTrue(ip_allowed('203.0.113.5', parse_allowed_networks('')))

    def test_single_ip_entries_match_exactly(self):
        networks = parse_allowed_networks('192.168.1.136,192.168.1.227')
        self.assertTrue(ip_allowed('192.168.1.136', networks))
        self.assertTrue(ip_allowed('192.168.1.227', networks))
        self.assertFalse(ip_allowed('192.168.1.141', networks))

    def test_cidr_entry_matches_any_address_in_the_subnet(self):
        networks = parse_allowed_networks('192.168.1.0/24')
        self.assertTrue(ip_allowed('192.168.1.141', networks))
        self.assertTrue(ip_allowed('192.168.1.254', networks))
        self.assertFalse(ip_allowed('192.168.2.1', networks))

    def test_mixed_single_ips_and_cidr_in_one_list(self):
        networks = parse_allowed_networks('10.0.0.5, 192.168.1.0/24')
        self.assertTrue(ip_allowed('10.0.0.5', networks))
        self.assertTrue(ip_allowed('192.168.1.1', networks))
        self.assertFalse(ip_allowed('10.0.0.6', networks))

    def test_unparseable_client_address_is_rejected_not_raised(self):
        networks = parse_allowed_networks('192.168.1.0/24')
        self.assertFalse(ip_allowed('not-an-ip', networks))


if __name__ == '__main__':
    unittest.main()
