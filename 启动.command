#!/bin/bash
# 古诗背诵工作台 · 启动脚本
# 直接以 file:// 打开 index.html：不需要本地服务器，也不会在文件夹里留下探测页。
# 数据和「双击 index.html」完全共用同一份（同一文件路径的 localStorage）。
cd "$(dirname "$0")" || exit 1
HTML="$PWD/index.html"
open -a "Google Chrome" "$HTML" 2>/dev/null || open "$HTML"
