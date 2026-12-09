#!/bin/sh
# Started by the bench-runner service as root: hand the runner a cgroup of its own, then drop to `bench`.
CG=/sys/fs/cgroup/bench
if [ -w /sys/fs/cgroup/cgroup.subtree_control ]; then
  # cgroup v2 only hands controllers down from a cgroup with no processes of its own. In a container
  # the top cgroup holds init and friends, so move them into a leaf first (as systemd does).
  if ! grep -q memory /sys/fs/cgroup/cgroup.subtree_control; then
    mkdir -p /sys/fs/cgroup/init
    for p in $(cat /sys/fs/cgroup/cgroup.procs); do echo "$p" > /sys/fs/cgroup/init/cgroup.procs 2>/dev/null; done
    echo +memory > /sys/fs/cgroup/cgroup.subtree_control 2>/dev/null
    echo +pids > /sys/fs/cgroup/cgroup.subtree_control 2>/dev/null
  fi
  mkdir -p "$CG/runner"
  echo "+memory +pids" > "$CG/cgroup.subtree_control" 2>/dev/null
  chown bench:bench "$CG" "$CG/cgroup.procs" "$CG/cgroup.subtree_control" "$CG/runner" "$CG/runner/cgroup.procs"
  echo $$ > "$CG/runner/cgroup.procs"
fi
# Refuse to run handed-in code if the sandbox can reach the network (wait a while before the next try).
if ! su-exec bench:bench /usr/bin/python3 /opt/bench/runner.py /etc/bench/bench.json --check; then
  echo "sandbox check failed: not starting"; sleep 300; exit 1
fi
exec su-exec bench:bench /usr/bin/python3 -u /opt/bench/runner.py /etc/bench/bench.json
