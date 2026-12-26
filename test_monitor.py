"""用模拟走步机验证指令边界。不会读取钥匙串或访问网络。"""

import io
import json
import unittest
from unittest.mock import Mock, patch, call
import monitor
import read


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
            self.assertEqual(requests, [call("get_prop", ["all"], retry_count=1)])

    def test_stop(self):
        requests, ok = simulate(["--armed"], 1801)
        self.assertTrue(ok)
        self.assertEqual(
            requests,
            [
                call("get_prop", ["all"], retry_count=1),
                call("set_state", ["stop"], retry_count=0),
                call("get_prop", ["state"], retry_count=1),
                call("get_prop", ["all"], retry_count=1),
            ],
        )


class TestSetup(unittest.TestCase):
    def code(self, stored, model="ksmb.walkingpad.v1"):
        """返回退出码与提示。3 表示需要用户处理，1 表示可以重试。"""
        device = Mock()
        device.return_value.info.return_value.model = model
        if model is None:
            device.return_value.info.side_effect = OSError
        errors = io.StringIO()
        with (
            patch.object(read, "Keyring") as keyring,
            patch.object(read, "Device", device),
            patch("sys.stderr", errors),
            self.assertRaises(SystemExit) as raised,
        ):
            keyring.return_value.get_password.side_effect = [stored]
            read.connect()
        return raised.exception.code, errors.getvalue().strip()

    def test_reason(self):
        def pair(ip):
            return f'{{"ip":"{ip}","token":"t","model":"ksmb.walkingpad.v1"}}'

        self.assertEqual(self.code(None), (3, "尚未配对，请先运行重新授权"))
        for stored, model in [
            ("{", "ksmb.walkingpad.v1"),
            (RuntimeError(), "ksmb.walkingpad.v1"),
            (pair("8.8.8.8"), "ksmb.walkingpad.v1"),
            (pair("10.0.0.2"), "ksmb.walkingpad.v3"),
        ]:
            self.assertEqual(self.code(stored, model)[0], 3)
        code, _ = self.code(pair("10.0.0.2"), None)
        self.assertIsInstance(code, str)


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
        # 只有读取可以重试，控制指令最多发一次。
        for c in pad.send.call_args_list:
            self.assertEqual(c.kwargs["retry_count"], int(c.args[0] == "get_prop"))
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

    def test_expired(self):
        """读取重试拖过停稳确认的有效期时，返回 blocked，不向设备发送。"""
        steps = ["start_speed", "state", "all", "run"]
        replies = [[2.5], ["stop"], ["mode:1", "sp:0.0", "time:0"], ["ok"]]
        for slow, expected in [(0, "sent"), (1, "blocked"), (2, "blocked")]:
            now = [100.0]
            pad = Mock()

            def send(method, value, retry_count):
                index = pad.send.call_count - 1
                now[0] += 4.1 if index == slow else 0.1
                return replies[index]

            def wait(seconds):
                now[0] += seconds

            pad.send.side_effect = send
            output = io.StringIO()
            with (
                patch.object(
                    monitor, "connect", return_value=(pad, "ksmb.walkingpad.v1")
                ),
                patch("time.sleep", wait),
                patch("time.monotonic", lambda: now[0]),
                patch("fcntl.flock"),
                patch("sys.argv", ["monitor.py", "--office"]),
                patch("sys.stdin", io.StringIO("\n".join(steps))),
                patch("sys.stdout", output),
            ):
                monitor.main()
            self.assertEqual(
                output.getvalue().splitlines()[-1], json.dumps([expected])
            )
            self.assertEqual(pad.send.call_count, 4 if expected == "sent" else 3)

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
