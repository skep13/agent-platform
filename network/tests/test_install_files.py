"""Everything the hub serves is also in the list of files an install copies. The other tests run from
this folder, so they can't notice a file that never reaches a real hub."""
import os
import shutil
import subprocess
import sys
import tempfile
import unittest

NETWORK = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, NETWORK)
import hub  # noqa: E402


@unittest.skipUnless(shutil.which("sh") and shutil.which("install"), "needs a Unix shell")
class InstallList(unittest.TestCase):
    def test_an_install_has_every_file_the_hub_serves(self):
        with tempfile.TemporaryDirectory() as to:
            subprocess.run(["sh", "deploy/files.sh", to], cwd=NETWORK, check=True)
            names = {name for name, _ in hub.PWA_FILES.values()} | {name for name in hub.PAGES.values() if name}
            for name in sorted(names | {"index.html", "home.html", "admin.html"}):
                with self.subTest(file=name):
                    self.assertTrue(os.path.isfile(os.path.join(to, "static", name)), f"{name} isn't installed")


if __name__ == "__main__":
    unittest.main()
