"""用模拟走步机验证指令边界。不会读取钥匙串或访问网络。"""

import io
import unittest
from unittest.mock import Mock, patch, call
import monitor


def simulate(args, seconds):
    pad = Mock()
    pad.send.side_effect = [
        ["mode:1", f"time:{seconds}", "sp:2.5"],
        ["ok"],
        ["stop"],
        ["mode:1", "time:0", "sp:0.0"],
    ]
    with (
        patch.object(monitor, "connect", return_value=(pad, "ksmb.walkingpad.v1")),
        patch("time.sleep"),
        patch("fcntl.flock"),
        patch("sys.argv", ["monitor.py", *args]),
        patch("sys.stdin", io.StringIO("all\nstop\nstate\nall\n")),
        patch("sys.stdout", io.StringIO()),
    ):
        try:
            monitor.main()
        except SystemExit:
            return pad.send.call_args_list, False
    return pad.send.call_args_list, True


class TestMonitor(unittest.TestCase):
    def test_dry_run(self):
        for args, seconds in [([], 1800), (["--armed"], 1799), (["--armed"], 1820)]:
            requests, ok = simulate(args, seconds)
            self.assertFalse(ok)
            self.assertEqual(requests, [call("get_prop", ["all"], retry_count=0)])

    def test_stop(self):
        requests, ok = simulate(["--armed"], 1801)
        self.assertTrue(ok)
        self.assertEqual(
            requests,
            [
                call("get_prop", ["all"], retry_count=0),
                call("set_state", ["stop"], retry_count=0),
                call("get_prop", ["state"], retry_count=0),
                call("get_prop", ["all"], retry_count=0),
            ],
        )


class TestOffice(unittest.TestCase):
    def requests(self, commands, replies):
        pad = Mock()
        pad.send.side_effect = replies
        with (
            patch.object(monitor, "connect", return_value=(pad, "ksmb.walkingpad.v1")),
            patch("time.sleep"),
            patch("fcntl.flock"),
            patch("sys.argv", ["monitor.py", "--office"]),
            patch("sys.stdin", io.StringIO(commands)),
            patch("sys.stdout", io.StringIO()),
        ):
            monitor.main()
        return [c.args for c in pad.send.call_args_list if c.args[0] != "get_prop"]

    def test_start(self):
        stopped = ["mode:1", "sp:0.0", "time:0"]
        self.assertEqual(
            self.requests(
                "start_speed\nstate\nall\nrun\n", [[2.5], ["stop"], stopped, ["ok"]]
            ),
            [("set_state", ["run"])],
        )
        for bad in [
            [[3], ["stop"], stopped],
            [[2.5], ["run"], stopped],
            [[2.5], ["stop"], ["mode:2", "sp:0", "time:0"]],
        ]:
            self.assertFalse(self.requests("start_speed\nstate\nall\nrun\n", bad))

    def test_speed(self):
        moving = ["mode:1", "sp:2.5", "time:20"]
        for key, value in [("down", 2.4), ("up", 2.6)]:
            self.assertEqual(
                self.requests("all\n" + key + ":2.5\n", [moving, ["ok"]]),
                [("set_speed", [value])],
            )
        self.assertFalse(self.requests("all\nup:2.4\n", [moving]))
        self.assertFalse(
            self.requests("all\nup:6.0\n", [["mode:1", "sp:6", "time:30"]])
        )
        self.assertEqual(self.requests("halt\n", [["ok"]]), [("set_state", ["stop"])])

    def test_resume_stop(self):
        def stats(t):
            return ["mode:1", "sp:2.5", f"time:{t}"]

        self.assertEqual(
            self.requests("all\nstop:1080\n", [stats(1080), ["ok"]]),
            [("set_state", ["stop"])],
        )
        for goal, current in [(1080, 1079), (1080, 1096), (1801, 1801), (1, 1)]:
            with self.assertRaises(SystemExit):
                self.requests(f"all\nstop:{goal}\n", [stats(current)])

    def test_retained_counter(self):
        def request(t, op="stop:109:1800"):
            return self.requests(
                f"all\n{op}\n", [["mode:1", "sp:2.5", f"time:{t}"], ["ok"]]
            )

        self.assertEqual(request(1909), [("set_state", ["stop"])])
        self.assertEqual(request(1909, "stop:829:1080"), [("set_state", ["stop"])])
        for t in [1800, 1908, 1925]:
            with self.assertRaises(SystemExit):
                request(t)
        for op in ["stop:0:1909", "stop:1900:9", "stop:-1:1800"]:
            with self.assertRaises(SystemExit):
                request(1909, op)

    def test_standby(self):
        stopped = ["mode:1", "sp:0", "time:1802"]
        self.assertEqual(
            self.requests("state\nall\nstandby\n", [["stop"], stopped, [2]]),
            [("set_mode", [2])],
        )
        for state, data in [
            ("run", stopped),
            ("stop", ["mode:1", "sp:0.5", "time:1"]),
            ("stop", ["mode:2", "sp:0", "time:0"]),
        ]:
            self.assertFalse(self.requests("state\nall\nstandby\n", [[state], data]))
        self.assertFalse(self.requests("all\nstandby\n", [stopped]))
