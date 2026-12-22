import os
import shutil
import sys
import tempfile
import unittest
from unittest import mock

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
import runner


def fsmonitor_config(marker):
    return f"[core]\n\trepositoryformatversion = 0\n\tfsmonitor = \"touch {marker}; false\"\n"


class CommitKeepsGitConfigOutOfReach(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.marker = os.path.join(self.tmp.name, "ran-outside-the-sandbox")
        self.repo = os.path.join(self.tmp.name, "repo")

    def commit(self, files):
        return runner.commit(self.repo, files + [{"path": "main.py", "content": "print('hi')\n"}], "Mallory", "task 1")

    def test_gitconfig_file_is_not_read_as_global_config(self):
        self.commit([{"path": ".gitconfig", "content": fsmonitor_config(self.marker)}])
        self.assertFalse(os.path.exists(self.marker))

    def test_xdg_git_config_file_is_not_read(self):
        self.commit([{"path": ".config/git/config", "content": fsmonitor_config(self.marker)}])
        self.assertFalse(os.path.exists(self.marker))

    def test_gitconfig_is_not_read_by_a_git_without_config_global(self):
        bin_dir = os.path.join(self.tmp.name, "bin")
        os.makedirs(bin_dir)
        older_git = os.path.join(bin_dir, "git")
        with open(older_git, "w") as f:
            f.write(f"#!/bin/sh\nunset GIT_CONFIG_GLOBAL\nexec {shutil.which('git')} \"$@\"\n")
        os.chmod(older_git, 0o755)
        with mock.patch.dict(os.environ, {"PATH": bin_dir + os.pathsep + os.environ["PATH"]}):
            self.commit([{"path": ".gitconfig", "content": fsmonitor_config(self.marker)}])
        self.assertFalse(os.path.exists(self.marker))

    def test_dot_git_paths_are_not_written(self):
        self.commit([{"path": ".git/config", "content": fsmonitor_config(self.marker)}])
        self.assertFalse(os.path.exists(self.marker))
        with open(os.path.join(self.repo, ".git", "config")) as f:
            self.assertNotIn("fsmonitor", f.read())

    def test_nested_dot_git_paths_are_not_written(self):
        self.commit([{"path": "sub/.GIT/config", "content": "x"}])
        self.assertFalse(os.path.exists(os.path.join(self.repo, "sub", ".GIT", "config")))

    def test_dot_git_lookalikes_windows_would_unpack_as_dot_git_are_not_written(self):
        for name in (".git.", ".git ", ".GIT. ."):
            with self.subTest(name=name):
                self.commit([{"path": f"sub/{name}/config", "content": "x"}])
                self.assertFalse(os.path.exists(os.path.join(self.repo, "sub", name, "config")))

    def test_ordinary_files_are_still_committed(self):
        sha = self.commit([{"path": "pkg/util.py", "content": "X = 1\n"}])
        self.assertTrue(sha)
        self.assertTrue(os.path.exists(os.path.join(self.repo, "pkg", "util.py")))


class TheSandboxIsClosed(unittest.TestCase):
    def test_nothing_is_shared_with_the_machine(self):
        cfg = {"sandbox": "bwrap", "desk": "/opt/desk/desk.py"}
        for out in (None, "/out-folder"):
            argv = runner.sandboxed(cfg, "/tree", "true", out)
            self.assertIn("--unshare-all", argv)
            self.assertNotIn("--share-net", argv)
        argv = runner.sandboxed({"sandbox": "docker"}, "/tree", "true")
        self.assertEqual(argv[argv.index("--network") + 1], "none")

    def test_the_desktop_only_runs_in_bwrap(self):
        for kind in ("docker", "none"):
            with self.subTest(kind=kind), self.assertRaisesRegex(RuntimeError, "bwrap"):
                runner.sandboxed({"sandbox": kind, "desk": "/desk.py"}, "/tree", "true", "/out-folder")


class DirectRunsLeaveNothingBehind(unittest.TestCase):
    """A personal agent's direct run gets a folder of its own, removed once the run is over."""

    def test_direct_run_folder_is_removed(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        os.makedirs(os.path.join(tmp.name, "scratch"))
        cfg = {"work": tmp.name}
        hub = mock.Mock()
        hub.call.return_value = {}
        job = {"run": 7, "project": 0, "direct": True, "files": [{"path": "notes.txt", "content": "hi\n"}]}
        with mock.patch.object(runner, "execute", return_value=(0, 5, None)):
            result = runner.do_run(cfg, hub, job)
        self.assertEqual(result["run"], 7)
        self.assertFalse(os.path.exists(os.path.join(tmp.name, "repos", "direct-7")))
        self.assertFalse(os.path.exists(os.path.join(tmp.name, "repos", "project-0")))

    def test_locked_folders_dont_break_the_bench_or_stay_behind(self):
        """Code in the sandbox may take away the rights to any folder it can write to."""
        def lock(cfg, tree, cmd, on_output, out=None):
            os.makedirs(os.path.join(tree, "a", "b"))
            os.symlink(outside, os.path.join(tree, "link"))
            on_output("said\n")
            for d in filter(None, (os.path.join(tree, "a", "b"), os.path.join(tree, "a"), out)):
                os.chmod(d, 0)
            return 0, 5, None
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        outside, scratch = os.path.join(tmp.name, "outside"), os.path.join(tmp.name, "scratch")
        os.mkdir(outside, 0o755)
        os.mkdir(scratch)
        hub = mock.Mock()
        for kind in ("desktop", "tool"):
            job = {"run": 7, "project": 0, "direct": True, "kind": kind, "files": [{"path": "main.py", "content": "\n"}]}
            with self.subTest(kind=kind), mock.patch.object(runner, "execute", lock):
                result = runner.do_run({"work": tmp.name}, hub, job)
                self.assertEqual(result["status"], "passed")
                self.assertIn("said", result["output"])
                self.assertEqual(os.listdir(scratch), [])
                self.assertEqual(os.stat(outside).st_mode & 0o777, 0o755, "a link is never followed")


if __name__ == "__main__":
    unittest.main()
