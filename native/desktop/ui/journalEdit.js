import { ref } from 'vue'
export const editableLog = ref(false)
// 每一行沿用原序号，避免滚动淘汰后编辑结果错位，也不允许修改收发字节。
export function editRow(row, text) {
  row.edited = text.replace(/[\r\n]+/g, ' ').slice(0, 65536)
}
