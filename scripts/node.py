#!/usr/bin/env python3
"""Copy build outputs back from the Barbecue node (its CLI has no fetch command).

    scripts/node.py fetch <workspace> <path>...      files land in .dccs/artifacts/
"""
import json
import pathlib
import subprocess
import sys

root = pathlib.Path(__file__).resolve().parent.parent
if len(sys.argv) < 4 or sys.argv[1] != "fetch":
    sys.exit(__doc__)
proc = subprocess.Popen([root / ".dccs/bin/dccs", "bridge"], cwd=root, text=True,
                        stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL)


def send(msg):
    proc.stdin.write(json.dumps({"jsonrpc": "2.0", **msg}) + "\n")
    proc.stdin.flush()
    while "id" in msg:
        reply = json.loads(proc.stdout.readline())
        if reply.get("id") == msg["id"]:
            return reply


send({"id": 0, "method": "initialize", "params": {
    "protocolVersion": "2024-11-05", "capabilities": {}, "clientInfo": {"name": "node.py", "version": "1"}}})
send({"method": "notifications/initialized"})
failed = False
for i, path in enumerate(sys.argv[3:], 1):
    r = send({"id": i, "method": "tools/call", "params": {
        "name": "dccs_fetch", "arguments": {"path": path, "workspace": sys.argv[2]}}})
    failed |= "error" in r or bool(r["result"].get("isError"))
    print(r.get("error") or "\n".join(c.get("text", "") for c in r["result"]["content"]))
proc.terminate()
sys.exit(failed)
