import json
import os
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "scripts"))
import monitor


if "--compose" in sys.argv:
    sys.argv.remove("--compose")
    COMPOSE = json.load(sys.stdin)
    SERVICES = COMPOSE["services"]
    PROBES = {key: service.get("healthcheck") for key, service in SERVICES.items()}

    class ProbeTest(unittest.TestCase):
        def test_monitor_covers_the_production_stack(self):
            self.assertEqual(set(monitor.SERVICES), set(SERVICES))

        def test_reader_isolation(self):
            api = SERVICES["api"]
            self.assertEqual(api["environment"]["KINDLE_READER_ENABLED"], "1")
            self.assertEqual(api["depends_on"]["renderer"]["condition"], "service_healthy")
            self.assertTrue(COMPOSE["networks"]["reader"]["internal"])
            self.assertEqual(set(SERVICES["renderer"]["networks"]), {"reader"})
            for name in ("renderer", "egress"):
                service = SERVICES[name]
                self.assertEqual(service["image"], api["image"])
                self.assertFalse(service.get("ports"))
                self.assertNotIn("private", service["networks"])
                self.assertNotIn("DATABASE_URL", service.get("environment", {}))

        def test_production_probes(self):
            for service, command in (("postgres", ["CMD", "pg_isready"]), ("api", ["CMD", "busybox", "wget"])):
                with self.subTest(service=service):
                    probe = PROBES[service]
                    self.assertEqual(probe["test"][:len(command)], command)
                    self.assertTrue(probe["start_period"])
                    self.assertEqual(probe["start_interval"], "5s")
                    self.assertEqual(probe["interval"], "30s")
                    self.assertEqual(probe["timeout"], "5s")
            self.assertIn("http://127.0.0.1:3000/ready", PROBES["api"]["test"])
            self.assertIn("127.0.0.1", PROBES["postgres"]["test"])


class MonitorTest(unittest.TestCase):
    def test_route_distributions_and_redaction(self):
        rows = [json.dumps({
            "event": "api-client-request", "method": "POST", "route": "/v1/sync/mutations",
            "statusCode": 503 if i == 20 else 200, "elapsedMs": i, "requestBytes": None,
            "upload": {"batchSize": 1, "stateWriteMs": 7 if i == 1 else None, "title": "secret"},
            "account": "secret", "clientVersion": "secret",
        }) for i in range(1, 21)]
        result = monitor.summarize(rows + [
            '{"event":"probe-failed"}', '{"event":"api-client-request","route":"/secret","statusCode":401,"upload":"malformed"}',
            '{"event":"api-client-request","route":"/v1/sync","method":"GET","statusCode":200,"upload":null}',
            '{"event":"api-client-request"}', '{"req":{"url":"secret"}}', 'partial', 'null',
        ])
        self.assertEqual(result["push"]["elapsedMs"], {"p50": 10, "p95": 19})
        self.assertEqual(result["push"]["stateWriteMs"]["p50"], 7)
        self.assertNotIn("requestBytes", result["push"])
        self.assertEqual(result["push"]["5xx"], 1)
        self.assertEqual(result["pull"]["requests"], 1)
        self.assertEqual(result["other"]["requests"], 1)
        self.assertEqual(result["other"]["4xx"], 1)
        self.assertEqual(result["probeFailures"], 1)
        self.assertNotIn("secret", json.dumps(result))

    def test_counter_reset_and_container_replacement(self):
        last = {"epoch": "a", "rx": 123}
        for current, expected in [
            ({"epoch": "b", "rx": 500}, {}),
            ({"epoch": "a", "rx": 30}, {}),
            ({"epoch": "a", "rx": 321}, {"rx": 198}),
        ]:
            with self.subTest(current=current):
                self.assertEqual(monitor.deltas(last, current), expected)

    def test_samples_and_alerts(self):
        now = 1_800_000_000
        counters = {"ticks": 10, "idle": 7, "iowait": 1, "rx_bytes": 100}

        def read_host():
            return {"availableMiB": 700, "diskUsedPct": 20}, counters.copy()

        def command(*args):
            if args[0] == "systemctl":
                return "success"
            if args[1] == "logs":
                self.assertIn("--tail", args)
                return ""
            return "0 stopped 0 false exited"

        with tempfile.TemporaryDirectory() as path, \
                patch.object(monitor, "BACKUPS", Path(path)), \
                patch.object(monitor, "host", side_effect=read_host) as host, \
                patch.object(monitor, "command", side_effect=command) as run, \
                patch.object(monitor, "boot_id", return_value="test-boot"):
            dump = Path(path, "novel-tracker-test.dump")
            dump.touch()
            os.utime(dump, (now, now))
            first, previous = monitor.snapshot(now, {})
            self.assertIn("backup-missing-or-stale", first["alerts"])
            self.assertIn("api-unhealthy", first["alerts"])
            self.assertIn("renderer-unhealthy", first["alerts"])
            self.assertIn("egress-unhealthy", first["alerts"])
            self.assertNotIn("cpuBusyPct", first)
            dump.with_suffix(".dump.sha256").touch()
            counters.update(ticks=110, idle=97, iowait=3, rx_bytes=210)
            with patch.object(monitor, "container_sample", return_value=({"status": "healthy", "oomKilled": False}, {})):
                second, state = monitor.snapshot(now + 300, previous)
            self.assertEqual(second["cpuBusyPct"], 10)
            self.assertEqual(second["ioWaitPct"], 2)
            self.assertEqual(second["network"]["rx_bytes"], 110)
            self.assertEqual(second["backupAgeSeconds"], 300)
            self.assertEqual(second["alerts"], [])
            self.assertNotIn("requests", state)
            state["api"] = {"epoch": "before-restart"}
            del counters["rx_bytes"]
            run.side_effect = lambda *args: "failed" if args[0] == "systemctl" else '{"event":"probe-failed"}'
            restarted = ({"status": "running", "oomKilled": True}, {"epoch": "restart"})
            with patch.object(monitor, "container_sample", return_value=restarted):
                interrupted, _ = monitor.snapshot(now + 600, state)
            for warning in ["api-unhealthy", "api-errors", "backup-failed", "api-log-interrupted", "no-default-route"]:
                self.assertIn(warning, interrupted["alerts"])

            host.side_effect = lambda: ({"availableMiB": 100, "diskUsedPct": 91}, counters.copy())
            run.side_effect = subprocess.TimeoutExpired(["docker"], 10)
            partial, _ = monitor.snapshot(now + 40 * 3600, state)
            for warning in ["backup-missing-or-stale", "low-memory", "low-disk", "sampling-gap",
                            "api-unavailable", "api-logs-unavailable", "backup-status-unavailable"]:
                self.assertIn(warning, partial["alerts"])


if __name__ == "__main__":
    unittest.main()
