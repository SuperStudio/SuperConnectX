import { defineConfig } from 'eslint/config'
import tseslint from 'typescript-eslint'
import eslintConfigPrettier from 'eslint-config-prettier'
import eslintPluginVue from 'eslint-plugin-vue'
import vueParser from 'vue-eslint-parser'

export default defineConfig(
  { ignores: ['**/node_modules', '**/dist', '**/out', '**/target', 'tests/reference/**', '**/gen'] },
  tseslint.configs.recommended,
  eslintPluginVue.configs['flat/recommended'],
  {
    files: ['**/*.vue'],
    languageOptions: {
      parser: vueParser,
      parserOptions: {
        ecmaFeatures: {
          jsx: true
        },
        extraFileExtensions: ['.vue'],
        parser: tseslint.parser
      }
    }
  },
  {
    files: ['**/*.{ts,mts,tsx,vue}'],
    rules: {
      'vue/require-default-prop': 'off',
      'vue/multi-word-component-names': 'off',
      'vue/block-lang': ['error', { script: { lang: 'ts' } }]
    }
  },
  {
    files: ['native/desktop/ui/**/*.vue'],
    rules: { 'vue/block-lang': 'off' }
  },
  {
    // 桌面界面只访问 Tauri 的命令接口，旧宿主仅允许在兼容测试中引用。
    files: [
      'apps/*/src/renderer/**/*.{ts,tsx,vue}',
      'native/desktop/ui/**/*.{js,ts,vue}',
      'packages/foundation/src/**/*.{ts,vue}'
    ],
    ignores: ['**/*.d.ts'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            {
              group: [
                'electron',
                'electron/*',
                '@electron-toolkit/*',
                '**/tests/reference/**',
                '@superx/foundation/main/**'
              ],
              message: '请通过 Tauri 命令访问桌面能力。'
            }
          ]
        }
      ]
    }
  },
  eslintConfigPrettier
)
