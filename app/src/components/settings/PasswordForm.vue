<script setup lang="ts">
import { computed, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { api } from '../../api'
import { useToast } from '../../composables/useToast'
import { errorText } from '../../utils/errorText'

const MIN_LENGTH = 8

const { t } = useI18n()
const toast = useToast()

const open = ref(false)
const busy = ref(false)
const error = ref('')
const current = ref('')
const password = ref('')
const canSave = computed(() => !!current.value && !!password.value && !busy.value)

function close() {
  open.value = false
  current.value = password.value = error.value = ''
}

async function save() {
  if (!canSave.value) return
  if (password.value.length < MIN_LENGTH) {
    error.value = t('settings.passwordTooShort')
    return
  }
  busy.value = true
  error.value = ''
  try {
    await api.changePassword(current.value, password.value)
    toast.success(t('settings.passwordChanged'))
    close()
  } catch (e) {
    error.value = errorText(e, 'password')
  } finally {
    busy.value = false
  }
}
</script>

<template>
  <button v-if="!open" class="settings-row w-full" @click="open = true">
    <span class="settings-row-label">{{ t('settings.changePassword') }}</span>
  </button>
  <form v-else class="space-y-3 px-4 py-3" @submit.prevent="save">
    <input
      v-model="current"
      type="password"
      name="current"
      autocomplete="current-password"
      class="input-field min-h-11 w-full px-3.5"
      :placeholder="t('settings.currentPassword')"
      :aria-label="t('settings.currentPassword')"
    />
    <input
      v-model="password"
      type="password"
      name="password"
      maxlength="128"
      autocomplete="new-password"
      class="input-field min-h-11 w-full px-3.5"
      :placeholder="t('login.newPassword')"
      :aria-label="t('login.newPassword')"
    />
    <p v-if="error" role="alert" class="text-[12px] text-red-400">{{ error }}</p>
    <div class="flex gap-2">
      <button type="submit" class="btn btn-primary min-h-11" :disabled="!canSave">{{ t('common.save') }}</button>
      <button type="button" class="btn btn-ghost min-h-11" @click="close">{{ t('common.cancel') }}</button>
    </div>
  </form>
</template>
