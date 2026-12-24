"""局域网适配层。命令行只读、到时停机和应用交互控制分开授权。"""

import fcntl
import json
import re
import sys
import time
from read import connect, fail, need_setup


def main():
    with open(__file__, "rb") as lock:
        monitor(lock)


def monitor(lock):
    try:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
    except BlockingIOError:
        need_setup("已有另一个监控程序在运行")
    pad, model = connect()
    if model != "ksmb.walkingpad.v1":
        need_setup("型号不支持，仅支持 A1 v1")
    interactive = sys.argv[1:] == ["--office"]
    enable = interactive or sys.argv[1:] == ["--armed"]
    stopped = target = 0

    def transmit(method, value):
        try:
            pad.send(method, [value], retry_count=0)
            return ["sent"]
        except Exception:
            return ["uncertain"]

    last_stats = None
    for request in sys.stdin:
        op = request.strip()
        if op in ("state", "all", "start_speed"):
            time.sleep(1 if interactive else 2)
            # 只读查询丢包时重试一次。最长约 13 秒，不超过上层 14 秒的等待。
            reply = pad.send("get_prop", [op], retry_count=1)
            if op == "state":
                stopped = time.monotonic() if reply == ["stop"] else 0
            if op == "start_speed":
                target = time.monotonic() if float(reply[0]) == 2.5 else 0
            if op == "all":
                last_stats = (time.monotonic(), dict(x.split(":") for x in reply))
            else:
                last_stats = None
        elif interactive and op == "halt":
            stopped = target = 0
            last_stats = None
            reply = transmit("set_state", "stop")
        elif (
            interactive
            and last_stats
            and op.split(":")[0] in ("manual", "preset", "run", "up", "down", "standby")
        ):
            stamp, stats = last_stats
            last_stats = None
            now = time.monotonic()
            mode, speed = int(stats["mode"]), float(stats["sp"])
            reply = ["blocked"]
            if 0 <= now - stamp < 1 and mode in (0, 1, 2):
                if speed == 0 and stopped and 0 <= now - stopped < 5:
                    if op == "manual" and mode != 1:
                        reply = transmit("set_mode", 1)
                    elif op == "standby" and mode != 2:
                        reply = transmit("set_mode", 2)
                    elif op == "preset" and mode == 1:
                        reply = transmit("set_start_speed", 2.5)
                    elif op == "run" and mode == 1 and target and 0 <= now - target < 6:
                        reply = transmit("set_state", "run")
                elif (
                    mode == 1
                    and 0.5 <= speed <= 6
                    and op in (f"up:{speed:.1f}", f"down:{speed:.1f}")
                ):
                    value = round(speed + (0.1 if op.startswith("up:") else -0.1), 1)
                    if 0.5 <= value <= 6:
                        reply = transmit("set_speed", value)
            stopped = target = 0
        elif (
            enable
            and last_stats
            and (
                op == "stop"
                or (interactive and re.fullmatch(r"stop:(?:[0-9]+:)?[0-9]+", op))
            )
        ):
            # 续走时机器可能从零开始，按本段目标核验新鲜读数。命令行仍固定 1800 秒。
            parts = op.split(":")
            baseline = int(parts[1]) if len(parts) == 3 else 0
            target_seconds = 1800 if op == "stop" else int(parts[-1])
            stamp, stats = last_stats
            last_stats = None
            if (
                stats["mode"] != "1"
                or not 11 <= target_seconds <= 1800
                or not target_seconds
                <= int(stats["time"]) - baseline
                <= target_seconds + 15
                or not 0 < float(stats["sp"]) <= 6
                or time.monotonic() - stamp > 1
            ):
                fail("当前样本无法确认到时，已取消指令。")
            # 不重试、不开机、不模拟启停切换。结果由后续状态读回核实。
            try:
                pad.send("set_state", ["stop"], retry_count=0)
                reply = ["sent"]
            except Exception:
                reply = ["uncertain"]
        else:
            fail("请求不在允许范围内。")
        print(json.dumps(reply), flush=True)


if __name__ == "__main__":
    try:
        main()
    except KeyboardInterrupt:
        sys.exit(0)
    except Exception as exc:
        fail(f"通信中断（{type(exc).__name__}），请用遥控器确认停机。")
