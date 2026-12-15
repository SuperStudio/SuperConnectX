<script setup>
const mode = defineModel({ type: String, default: 'once' })
</script>
<template>
  <select v-model="mode" :aria-label="$t('desktop.credentials')" :title="$t('desktop.vault')">
    <option value="once">{{ $t('desktop.once') }}</option>
    <option value="save">{{ $t('desktop.save') }}</option>
    <option value="use">{{ $t('desktop.use') }}</option>
    <option value="forget">{{ $t('desktop.forget') }}</option>
  </select>
</template>
