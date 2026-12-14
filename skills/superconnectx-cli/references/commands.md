# 参数核对

- 用 `cx profile ls --json`、`cx profile show board --json` 查询本地串口连接。用 `cx cmd ls --json`、`cx cmd show demo --json` 核对预设顺序和策略。
- 用 `cx send 1 "01 03" --hex --crc modbus --dry-run --json-v2` 离线核对帧。HEX 默认无行尾，文本继承配置，默认 CRLF。MODBUS 单发默认低字节优先，预设默认高字节优先。显式指定 `--crc-order low-first` 或 `high-first` 前确认协议。
- `--strict-target` 拒绝未知别名。预演的 `onlineChecked=false` 表示没有核实在线状态。编号代表 COM 号，不能用列表序号替代。
- 超时显式写 `3s` 或 `3000ms`。用 `--non-interactive` 禁用提示。不要通过增加 `--yes` 绕过授权。
