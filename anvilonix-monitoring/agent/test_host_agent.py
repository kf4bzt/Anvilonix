import tempfile
import unittest
from pathlib import Path
from host_agent import collect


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


if __name__ == '__main__':
    unittest.main()
