#!/bin/zsh
cd "${0:A:h}" || exit 1
echo '请先退出步间，避免同时运行两个控制程序。请握好遥控器，确认机器当前已停止。'
echo '启用后会跟踪后续以 2.5 km/h 开始的定速运动，到 30 分钟尝试停机。'
echo '断网、合盖或关闭窗口后无法保证停机。输入 YES 并回车启用，直接回车退出。'
read -r answer
[[ "$answer" == YES ]] || exit 0
exec /usr/bin/caffeinate -i .runtime/node watch.ts --armed
