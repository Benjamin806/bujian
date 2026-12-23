#!/bin/zsh
cd "${0:A:h}" || exit 1
echo '将通过小米中国大陆区扫码读取设备列表，仅保存走步机本地连接信息。'
.venv/bin/python -E -s connect.py cn && zsh 读取状态.command
