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


def need_setup(message):
    """重试无法解决、需要用户处理的问题。应用凭退出码 3 把原因显示在设备卡片上。"""
    print(message, file=sys.stderr, flush=True)
    sys.exit(3)


def connect():
    stage = "读取配对信息"
    try:
        stored = Keyring().get_password("WalkingPad A1 LAN", "local-pad")
        if not stored:
            need_setup("尚未配对，请先运行重新授权")
        config = json.loads(stored)
        address = ipaddress.IPv4Address(config["ip"])
        if not address.is_private or address.is_loopback or address.is_link_local:
            need_setup("保存的地址无效，请重新授权")
        stage = "核对走步机型号"
        pad = Device(str(address), config["token"], timeout=4)
        model = pad.info().model
        if model != config["model"] or model not in (
            "ksmb.walkingpad.v1",
            "ksmb.walkingpad.v3",
        ):
            need_setup("走步机型号不符，请重新授权")
        return pad, model
    except Exception as exc:
        if stage == "读取配对信息":
            need_setup("读取配对信息失败，请重新授权")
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
