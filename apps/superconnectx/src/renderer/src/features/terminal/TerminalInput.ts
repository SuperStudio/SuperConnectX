const keys: Record<string, string> = {
  Enter: '\r',
  Escape: '\x1b',
  Backspace: '\x7f',
  Tab: '\t',
  Delete: '\x1b[3~',
  Insert: '\x1b[2~',
  PageUp: '\x1b[5~',
  PageDown: '\x1b[6~',
  F1: '\x1bOP',
  F2: '\x1bOQ',
  F3: '\x1bOR',
  F4: '\x1bOS',
  F5: '\x1b[15~',
  F6: '\x1b[17~',
  F7: '\x1b[18~',
  F8: '\x1b[19~',
  F9: '\x1b[20~',
  F10: '\x1b[21~',
  F11: '\x1b[23~',
  F12: '\x1b[24~'
}
const cursorKeys: Record<string, string> = {
  ArrowUp: 'A',
  ArrowDown: 'B',
  ArrowRight: 'C',
  ArrowLeft: 'D',
  Home: 'H',
  End: 'F'
}

// 普通字符交给 input / compositionend，避免输入法候选键被误发给远端。
export function terminalKey(event: KeyboardEvent, appCursor: boolean): string | undefined {
  if (event.isComposing || event.keyCode === 229 || event.metaKey) return
  const key = event.key
  if (event.ctrlKey && event.shiftKey && ['a', 'c', 'v'].includes(key.toLowerCase())) return
  let data = keys[key]
  if (cursorKeys[key]) data = '\x1b' + (appCursor ? 'O' : '[') + cursorKeys[key]
  if (key === 'Tab' && event.shiftKey) data = '\x1b[Z'
  if (
    event.ctrlKey &&
    !event.altKey &&
    key.length === 1 &&
    (/^[a-z]$/i.test(key) || '@[\\]^_ '.includes(key))
  ) {
    data = String.fromCharCode(key.toUpperCase().charCodeAt(0) & 31)
  }
  return data
}

// 粘贴模式下剔除可能提前结束粘贴的转义字符。
export function terminalPaste(text: string, bracketed: boolean): string {
  return bracketed
    ? '\x1b[200~' + text.replaceAll('\x1b', '').replaceAll('\u009b', '') + '\x1b[201~'
    : text.replace(/\r?\n/g, '\r')
}
