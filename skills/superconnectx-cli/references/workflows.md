# 工作流程

用户仅要求检查时停在预演。需要在线时先用 `cx ls --json`、`cx info 1 --json` 核实目标。确认设备支持 AT、用户授权向该目标发送一次且预演为 `41 54 0D 0A` 后，可执行以下示例。

```sh
cx send 1 AT --eol crlf --expect OK --fail-on ERROR --timeout 3s --json-v2
```

对预设先执行 `cx run 1 demo --count 3 --dry-run --json-v2`，核对 totalFrames、totalBytes 与每一步。预演可能显示敏感字节。

仅在 capabilities 报告 backgroundSessions 时使用 `cx ps --json` 和 `cx logs ID --tail 20 --json`。替换 ID 为实际会话号。只等后续输入用 `cx wait --session ID --expect READY --timeout 3s`。已有会话失效或被占用时停止，不回退为直连写入。退出 attach 不会关闭所有者。
