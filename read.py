"""只读适配层：调用 python-miio 和 macOS 钥匙串，不把凭据传给上层。"""

import ipaddress
import json
import logging
import sys
import time

from keyring.backends.macOS import Keyring
from miio import Device

logging.disable(logging.CRITICAL)


def fail(message):
    sys.exit(message)


def connect():
    stage = "读取 macOS 钥匙串"
    try:
        stored = Keyring().get_password("WalkingPad A1 LAN", "local-pad")
        if not stored:
            fail("尚未授权 WalkingPad，请先在本机完成配对。")
        config = json.loads(stored)
        address = ipaddress.IPv4Address(config["ip"])
        if not address.is_private or address.is_loopback or address.is_link_local:
            fail("连接地址不是局域网地址。")
        stage = "核对走步机型号"
        pad = Device(str(address), config["token"], timeout=4)
        model = pad.info().model
        if model != config["model"] or model not in (
            "ksmb.walkingpad.v1",
            "ksmb.walkingpad.v3",
        ):
            fail("设备型号不匹配，已停止。")
        return pad, model
    except Exception as exc:
        fail(f"{stage}失败（{type(exc).__name__}）。请检查网络和设备授权。")


def main():
    pad, model = connect()
    print(json.dumps({"model": model}), flush=True)
    for prop in ("all", "state", "start_speed", "goal"):
        time.sleep(2)
        try:
            response = pad.send("get_prop", [prop], retry_count=1)
        except Exception as exc:
            print(json.dumps({"field": prop, "error": type(exc).__name__}), flush=True)
            continue
        print(json.dumps({"field": prop, "data": response}), flush=True)


if __name__ == "__main__":
    main()
