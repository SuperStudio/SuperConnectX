// 仅用于展示。驱动、备注和占用判断始终使用完整路径，不能拿短名去打开设备。
export function serialName(path: string): string {
  return path.replace(/^\/dev\/(?:cu|tty)\.(?=.)/, '').replace(/^.*[\\/]/, '') || path
}

// Windows 既有 COM10 也有带设备命名空间的写法，两者必须命中同一枚举项。
export function canonical(path: string, ports: { path: string }[]): string {
  if (!path) return path
  const alias = /^(?:\\\\\.\\)?COM\d+$/i.test(path)
    ? serialName(path).toUpperCase()
    : path.replace(/^\/dev\/tty\./, '/dev/cu.')
  return alias !== path && ports.some((p) => p.path === alias) ? alias : path
}

// 编号仅供显示，离线页仍可从本机编号表取名。Windows 由系统直接返回 COM 号。
export function serialLabel(path: string, aliases: Record<string, string>): string {
  const name = aliases[path] || aliases[path.replace(/^\/dev\/tty\./, '/dev/cu.')]
  return typeof name === 'string' && /^COM[1-9]\d*$/.test(name) ? name : serialName(path)
}

export function serialOption(
  port: { path: string; displayName?: string; friendlyName?: string },
  details = true
): string {
  if (port.displayName) return port.displayName
  const name = serialName(port.path)
  const product = details && port.friendlyName?.trim()
  if (!product || product === name) return name
  // 部分 Windows 驱动在友好名称末尾已经带了端口号。
  const suffix = '(' + name + ')'
  const description = product.endsWith(suffix) ? product.slice(0, -suffix.length).trim() : product
  return description ? name + ' · ' + description : name
}
