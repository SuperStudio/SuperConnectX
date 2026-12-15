#!/bin/sh
set -eu
rule=/etc/udev/rules.d/70-superconnectx-serial.rules

# postinst 和 postrm 共用脚本。旧包升级、回滚时不能删除新版本的规则。
case "${1:-}" in
  configure|repair)
    mkdir -p /etc/udev/rules.d
    cat > "$rule" <<'RULES'
SUBSYSTEM=="tty", KERNEL=="ttyUSB[0-9]*", TAG+="uaccess"
SUBSYSTEM=="tty", KERNEL=="ttyACM[0-9]*", TAG+="uaccess"
SUBSYSTEM=="tty", KERNEL=="ttyAMA[0-9]*", TAG+="uaccess"
SUBSYSTEM=="tty", KERNEL=="rfcomm[0-9]*", TAG+="uaccess"
SUBSYSTEM=="tty", KERNEL=="ttyS[0-9]*", TAG+="uaccess"
RULES
    ;;
  remove|purge) rm -f "$rule" ;;
  *) exit 0 ;;
esac

# 离线安装时 udev 可能尚未启动，保留规则供开机加载。手动修复则必须报告失败。
refresh() {
  udevadm control --reload-rules &&
    udevadm trigger --subsystem-match=tty --action=add &&
    udevadm settle --timeout=10
}
if ! refresh; then
  echo '无法刷新串口权限，请检查 udev 服务并重新插拔设备' >&2
  if [ "$1" = repair ]; then exit 1; fi
fi
