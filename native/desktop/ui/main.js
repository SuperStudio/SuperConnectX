import { notify } from '../../../apps/superconnectx/src/renderer/src/notifications'
import { installChoicePopup } from './choicePopup'
import { createApp } from 'vue'
import { popupKey } from '@superx/foundation/shell/popup'
import { nativeMenu } from './nativeMenu'
import {
  ElSlider,
  ElCheckbox,
  ElCheckboxGroup,
  ElSwitch,
  ElInputNumber,
  ElRadioGroup,
  ElRadioButton,
  ElDialog,
  ElForm,
  ElFormItem,
  ElInput,
  ElButton,
  ElCard,
  ElIcon,
  ElTag,
  ElTooltip
} from 'element-plus'
import {
  Monitor,
  Lock,
  Cpu,
  FolderOpened,
  EditPen,
  Operation,
  Setting,
  Plus,
  Refresh,
  Sort,
  ArrowRight,
  Link,
  Edit,
  Delete,
  Close,
  Check
} from '@element-plus/icons-vue'
import 'element-plus/dist/index.css'
import '@renderer/assets/main.css'
import { i18n } from '@renderer/locales'
import App from './App.vue'
import DetachedTerminal from './DetachedTerminal.vue'
import './buttons.css'

// 仅注册共享组件实际使用的控件，不加载 Electron preload 或整套编辑器。
// 副窗只挂载终端视图，避免重复初始化工作区和会话恢复。
const label = window.__TAURI__?.window?.getCurrentWindow?.()?.label
const terminal = /^terminal-(\d+)$/.exec(label)
const app = terminal ? createApp(DetachedTerminal, { id: Number(terminal[1]) }) : createApp(App)
app.provide(popupKey, (items, select, anchor) => {
  nativeMenu(items, select, anchor).catch((e) => notify.error(String(e)))
})
for (const [name, icon] of Object.entries({
  Monitor,
  Lock,
  Cpu,
  FolderOpened,
  EditPen,
  Operation,
  Setting,
  Plus,
  Refresh,
  Sort,
  ArrowRight,
  Link,
  Edit,
  Delete,
  Close,
  Check
}))
  app.component(name, icon)
for (const component of [
  ElSlider,
  ElCheckbox,
  ElCheckboxGroup,
  ElSwitch,
  ElInputNumber,
  ElRadioGroup,
  ElRadioButton,
  ElDialog,
  ElForm,
  ElFormItem,
  ElInput,
  ElButton,
  ElCard,
  ElIcon,
  ElTag,
  ElTooltip
])
  app.use(component)
i18n.global.locale.value = 'zh-CN'
app.use(i18n).mount('#app')

installChoicePopup()

// 主窗口改用 WebView 内部拖放。外部文件仍须走“打开”流程，不能让默认导航替换运行中的工作区。
function preventFileNavigation(event) {
  if (event.dataTransfer?.types.includes('Files')) event.preventDefault()
}
document.addEventListener('dragover', preventFileNavigation, true)
document.addEventListener('drop', preventFileNavigation, true)
