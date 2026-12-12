// 与 Rust Codec 支持的编码保持一致，串口和 Telnet 共用下拉选项。
export const encodings = {
  utf8: 'UTF-8',
  gb2312: 'GB2312',
  gbk: 'GBK',
  gb18030: 'GB18030',
  big5: 'BIG5',
  'shift-jis': 'Shift-JIS',
  'euc-kr': 'EUC-KR',
  ascii: 'ASCII',
  latin1: 'ISO-8859-1',
  latin2: 'ISO-8859-2',
  'koi8-r': 'KOI8-R',
  'windows-1251': 'Windows-1251',
  'windows-1252': 'Windows-1252',
  'iso-8859-5': 'ISO-8859-5',
  utf16le: 'UTF-16LE',
  utf16be: 'UTF-16BE'
}
