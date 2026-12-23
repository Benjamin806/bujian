# 仅限本次本机授权。二维码只在本机内存和窗口中显示。
import sys, logging, ipaddress, re, json, threading, hashlib
from pathlib import Path
from urllib.parse import urlparse
from keyring.backends.macOS import Keyring
from miio import Device
import AppKit as A
from PyObjCTools import AppHelper

logging.disable(logging.CRITICAL)
region = sys.argv[1] if len(sys.argv) > 1 else "cn"
sys.argv = sys.argv[:1]
if not Path(__file__).with_name("xref.py").is_file():
    sys.exit("缺少扫码组件，请先运行 zsh install.sh。")
if (
    hashlib.sha256(Path(__file__).with_name("xref.py").read_bytes()).hexdigest()
    != "e4eb8220df0f68c945c21cde5dbc5a0a276e7a035857b568d9423788ef192a30"
):
    sys.exit("登录工具校验未通过")
import xref

if region not in xref.SERVERS:
    sys.exit("不支持该米家地区。")
client = xref.QrCodeXiaomiCloudConnector()
step = "二维码请求"


def valid(url):
    u = urlparse(url)
    if u.scheme != "https" or not u.hostname or not u.hostname.endswith((".xiaomi.com", ".mi.com")):
        raise ValueError("domain")


def request(method, url, **params):
    valid(url)
    params.setdefault("timeout", 14)
    return original(method, url, **params)


original = client._session.request
client._session.request = request


def lookup():
    global step
    step = "小米授权"
    if not client.login_step_3() or not client.login_step_4():
        raise ValueError()
    print("已授权，正在筛选 WalkingPad", flush=True)
    step = "查询米家设备"
    homes = client.get_homes(region)["result"]["homelist"]
    items = {}
    for home in homes:
        devices = (
            client.get_devices(region, home["id"], client.userId)["result"][
                "device_info"
            ]
            or []
        )
        for device in devices:
            if re.fullmatch(r"ksmb\.walkingpad\.v[0-9]+", device.get("model") or ""):
                items[device["did"]] = device
    print("走步机数量", len(items), flush=True)
    if len(items) != 1:
        raise ValueError()
    item = next(iter(items.values()))
    step = "核对本地设备地址"
    ip = ipaddress.IPv4Address(item["localip"])
    print("型号", item["model"], flush=True)
    if not ip.is_private or ip.is_loopback or ip.is_link_local:
        raise ValueError()
    token = item["token"]
    if item["model"] != "ksmb.walkingpad.v1":
        raise ValueError("仅支持 A1 v1")
    if not re.fullmatch("[a-fA-F0-9]{32}", token):
        raise ValueError()
    step = "本地握手与身份核对"
    dev = Device(str(ip), token, timeout=4)
    info = dev.info()
    if info.model != item["model"]:
        raise ValueError()
    print("走步机型号匹配", info.model, flush=True)
    step = "保存走步机本地连接信息到钥匙串"
    Keyring().set_password(
        "WalkingPad A1 LAN",
        "local-pad",
        json.dumps(dict(ip=str(ip), model=info.model, token=token)),
    )
    print("走步机本地连接信息已保存", flush=True)


done = []


def run():
    try:
        lookup()
        done.append(True)
    except Exception as err:
        print(step, "未完成", type(err).__name__, flush=True)
    finally:
        AppHelper.callAfter(app.stop_, None)


try:
    if not client.login_step_1():
        raise ValueError()
    step = "请求小米二维码"
    img = client._session.get(client._qr_image_url)
    img.raise_for_status()
    app = A.NSApplication.sharedApplication()
    app.setActivationPolicy_(A.NSApplicationActivationPolicyAccessory)
    win = A.NSWindow.alloc().initWithContentRect_styleMask_backing_defer_(
        A.NSMakeRect(0, 0, 450, 470),
        A.NSWindowStyleMaskTitled,
        A.NSBackingStoreBuffered,
        False,
    )
    win.setTitle_("WalkingPad · 请用米家扫一扫并在手机上确认登录")
    win.setBackgroundColor_(A.NSColor.whiteColor())
    image = A.NSImage.alloc().initWithData_(
        A.NSData.dataWithBytes_length_(img.content, len(img.content))
    )
    if not image:
        raise ValueError()
    view = A.NSImageView.alloc().initWithFrame_(A.NSMakeRect(10, 30, 430, 430))
    view.setImage_(image)
    view.setImageScaling_(A.NSImageScaleProportionallyUpOrDown)
    win.contentView().addSubview_(view)
    label = A.NSTextField.labelWithString_("仅将走步机的本地连接信息保存在 Mac 钥匙串")
    label.setTextColor_(A.NSColor.blackColor())
    label.sizeToFit()
    label.setFrameOrigin_(((450 - label.frame().size.width) / 2, 11))
    win.contentView().addSubview_(label)
    win.center()
    win.setLevel_(A.NSFloatingWindowLevel)
    win.makeKeyAndOrderFront_(None)
    app.activateIgnoringOtherApps_(True)
    print("已显示本机二维码", flush=True)
    threading.Thread(target=run, daemon=True).start()
    app.run()
    if not done:
        sys.exit(1)
except Exception as err:
    print(step, "未完成", type(err).__name__, flush=True)
    sys.exit(1)
