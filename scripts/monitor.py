"""One host sample and a bounded summary of the preceding API log window."""
import json
import math
import shutil
import subprocess
import time
from pathlib import Path

STATE = Path("/var/lib/novel-tracker-monitor/counters.json")
BACKUPS = Path("/var/backups/novel-tracker")
LOG_LIMIT = 10000
SERVICES = ("api", "postgres", "keycloak", "renderer", "egress")


def command(*args):
    # Leave room for the backup and log samples within systemd's 45s limit
    # even when Docker is unresponsive for all six container inspections.
    timeout = 3 if args[:2] == ("docker", "inspect") else 10
    return subprocess.check_output(args, text=True, timeout=timeout, stderr=subprocess.DEVNULL)


def distribution(values):
    ordered = sorted(values)
    return {f"p{p}": ordered[math.ceil(len(ordered) * p / 100) - 1] for p in (50, 95)}


def summarize(lines):
    # Only fixed metric names leave this process. Never persist log messages,
    # headers, user input, URLs, request IDs or per-client dimensions.
    routes = {("/v1/sync", "GET"): "pull", ("/v1/sync/mutations", "POST"): "push"}
    groups = {}
    failures = 0
    for line in lines:
        try:
            row = json.loads(line)
        except ValueError:
            continue
        if not isinstance(row, dict):
            continue
        if row.get("event") == "probe-failed":
            failures += 1
        if row.get("event") != "api-client-request":
            continue
        if not isinstance(row.get("statusCode"), int):
            continue
        name = routes.get((str(row.get("route")), str(row.get("method"))), "other")
        if not isinstance(row.get("upload"), dict):
            row["upload"] = {}
        groups.setdefault(name, []).append(row)

    result = {"probeFailures": failures, "logLimitReached": len(lines) >= LOG_LIMIT}
    for name, rows in groups.items():
        counts = {"requests": len(rows), "4xx": 0, "5xx": 0}
        for row in rows:
            status = row["statusCode"]
            if 400 <= status < 600:
                counts[f"{status // 100}xx"] += 1
        for key in ("elapsedMs", "requestBytes", "responseBytes", "batchSize",
                    "receiveAndParseMs", "preHandlerMs", "poolMs", "beginMs", "prepareMs",
                    "advisoryLockMs", "stateReadMs", "stateDecodeMs", "lookupMs", "mergeMs",
                    "logWriteMs", "stateEncodeMs", "stateWriteMs", "commitMs", "responseEncodeMs"):
            values = [row.get(key, row["upload"].get(key)) for row in rows]
            values = [v for v in values if isinstance(v, (int, float)) and math.isfinite(v)]
            if values:
                counts[key] = distribution(values)
        result[name] = counts
    return result


def tcp(pid):
    lines = [line.split() for line in Path(f"/proc/{pid}/net/snmp").read_text().splitlines()
             if line.startswith("Tcp:")]
    counters = dict(zip(*lines))
    result = {k: int(counters[k]) for k in ("OutSegs", "RetransSegs")}
    extra = [line.split() for line in Path(f"/proc/{pid}/net/netstat").read_text().splitlines()
             if line.startswith("TcpExt:")]
    extended = dict(zip(*extra))
    if "TCPSynRetrans" in extended:
        result["TCPSynRetrans"] = int(extended["TCPSynRetrans"])
    return result


def host():
    cpu = list(map(int, Path("/proc/stat").read_text().splitlines()[0].split()[1:9]))
    memory = {line.split(":")[0]: int(line.split()[1]) for line in Path("/proc/meminfo").read_text().splitlines()}
    pressure = Path("/proc/pressure/memory")
    disk = shutil.disk_usage("/")
    counters = dict(tcp("self"), ticks=sum(cpu), idle=cpu[3], iowait=cpu[4])
    for route in Path("/proc/net/route").read_text().splitlines():
        iface, dest, *_ = route.split()
        if dest == "00000000":
            net = Path("/sys/class/net") / iface / "statistics"
            for key in ("rx_bytes", "tx_bytes", "rx_dropped", "tx_dropped", "rx_errors", "tx_errors"):
                counters[key] = int((net / key).read_text())
            break
    return {
        "availableMiB": memory["MemAvailable"] // 1024,
        "swapUsedMiB": (memory["SwapTotal"] - memory["SwapFree"]) // 1024,
        "memoryStallPct60s": float(pressure.read_text().split()[2].split("=")[1]) if pressure.exists() else None,
        "diskUsedPct": round(100 * disk.used / disk.total, 1),
        "diskFreeMiB": disk.free // 1048576,
    }, counters


def deltas(previous, current):
    # Suppress the first interval after boot or container replacement.
    if previous.get("epoch") != current["epoch"]:
        return {}
    return {k: value - previous[k] for k, value in current.items()
            if k != "epoch" and k in previous and value >= previous[k]}


def container_sample(container, previous):
    # Only fetch status fields. Never capture the environment or probe output.
    info = command("docker", "inspect", "--format",
                   "{{.State.Pid}} {{.State.StartedAt}} {{.RestartCount}} {{.State.OOMKilled}} "
                   "{{if .State.Health}}{{.State.Health.Status}}{{else}}{{.State.Status}}{{end}}", container)
    pid, started, restarts, oom, status = info.split()
    report = {"status": status, "restarts": int(restarts), "oomKilled": oom == "true"}
    if pid == "0":
        return report, {}
    counters = {"epoch": started, **tcp(pid)}
    # The production host uses the unified cgroup v2 hierarchy.
    for line in Path(f"/proc/{pid}/cgroup").read_text().splitlines():
        if not line.startswith("0::/"):
            continue
        group = Path("/sys/fs/cgroup") / line[4:]
        if (group / "memory.current").is_file():
            report["memoryMiB"] = round(int((group / "memory.current").read_text()) / 1048576, 1)
            cpu = dict(line.split() for line in (group / "cpu.stat").read_text().splitlines())
            counters["cpuUsec"] = int(cpu["usage_usec"])
    report.update(deltas(previous, counters))
    return report, counters


def boot_id():
    return Path("/proc/sys/kernel/random/boot_id").read_text().strip()


def snapshot(now, previous):
    report, counters = host()
    counters["epoch"] = boot_id()
    change = deltas(previous.get("host", {}), counters)
    ticks = change.pop("ticks", 0)
    if ticks and "idle" in change and "iowait" in change and now > previous["time"]:
        report["cpuBusyPct"] = round(100 * (1 - change.pop("idle") / ticks), 2)
        report["ioWaitPct"] = round(100 * change.pop("iowait") / ticks, 2)
        report["intervalSeconds"] = now - previous["time"]
        report["network"] = change
    state = {"time": now, "host": counters}
    alerts = []
    if "rx_bytes" not in counters:
        alerts.append("no-default-route")
    if report["availableMiB"] < 256:
        alerts.append("low-memory")
    if report["diskUsedPct"] >= 85:
        alerts.append("low-disk")

    complete = [p.stat().st_mtime for p in BACKUPS.glob("novel-tracker-*.dump")
                if p.with_suffix(".dump.sha256").is_file()]
    age = now - max(complete) if complete else None
    report["backupAgeSeconds"] = int(age) if age is not None else None
    if age is None or age > 36 * 3600:
        alerts.append("backup-missing-or-stale")
    try:
        result = command("systemctl", "show", "novel-tracker-backup.service", "--property=Result", "--value").strip()
        if result != "success":
            alerts.append("backup-failed")
    except subprocess.SubprocessError:
        alerts.append("backup-status-unavailable")

    for service in (*SERVICES, "shared-caddy"):
        container = "novel-tracker-" + service + "-1" if service != "shared-caddy" else service
        try:
            sample, state[service] = container_sample(container, previous.get(service, {}))
            report[service] = sample
            if sample["status"] not in ("healthy", "running") or sample["oomKilled"]:
                alerts.append(service + "-unhealthy")
        except (OSError, ValueError, subprocess.SubprocessError):
            alerts.append(service + "-unavailable")

    if previous.get("api") and previous["api"]["epoch"] != state.get("api", {}).get("epoch"):
        alerts.append("api-log-interrupted")
    since = previous.get("time", now - 300)
    if since >= now or now - since > 600:
        alerts.append("sampling-gap")
        since = now - 300
    try:
        lines = command("docker", "logs", "--since", str(since), "--until", str(now),
                        "--tail", str(LOG_LIMIT), "novel-tracker-api-1").splitlines()
        summary = summarize(lines)
        summary["windowSeconds"] = now - since
        report["requests"] = summary
        if summary["logLimitReached"]:
            alerts.append("log-limit")
        if summary["probeFailures"] or any(group.get("5xx") for group in summary.values() if isinstance(group, dict)):
            alerts.append("api-errors")
    except subprocess.SubprocessError:
        alerts.append("api-logs-unavailable")
    report["alerts"] = alerts
    return report, state


if __name__ == "__main__":
    try:
        previous = json.loads(STATE.read_text())
    except (FileNotFoundError, json.JSONDecodeError):
        previous = {}
    report, state = snapshot(int(time.time()), previous)
    tmp = STATE.with_suffix(".tmp")
    tmp.write_text(json.dumps(state))
    tmp.replace(STATE)
    # systemd interprets the priority prefix. History follows journal retention.
    print(("<4>" if report["alerts"] else "<6>") + json.dumps(report, separators=(",", ":")))
