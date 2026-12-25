<script setup lang="ts">
import { computed, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { api } from '../../api'
import { useAuth } from '../../composables/useAuth'
import { useToast } from '../../composables/useToast'
import { errorText } from '../../utils/errorText'

const { t } = useI18n()
const toast = useToast()
const { setEmail } = useAuth()

const step = ref<'closed' | 'address' | 'code'>('closed')
const busy = ref(false)
const error = ref('')
const email = ref('')
const password = ref('')
const code = ref('')
const ready = computed(() => (step.value === 'code' ? /^\d{6}$/.test(code.value) : !!email.value && !!password.value))

function close() {
  step.value = 'closed'
  email.value = password.value = code.value = error.value = ''
}

async function submit() {
  if (!ready.value || busy.value) return
  const confirming = step.value === 'code'
  busy.value = true
  error.value = ''
  try {
    if (confirming) {
      setEmail((await api.confirmEmailChange(email.value, code.value)).email)
      toast.success(t('settings.emailChanged'))
      close()
    } else {
      await api.requestEmailChange(email.value, password.value)
      step.value = 'code'
    }
  } catch (e) {
    error.value = errorText(e, confirming ? 'emailCode' : 'email')
  } finally {
    busy.value = false
  }
}
</script>

<template>
  <button v-if="step === 'closed'" class="settings-row w-full" @click="step = 'address'">
    <span class="settings-row-label">{{ t('settings.changeEmail') }}</span>
  </button>
  <form v-else class="space-y-3 px-4 py-3" @submit.prevent="submit">
    <template v-if="step === 'address'">
      <input
        v-model.trim="email"
        type="email"
        name="email"
        maxlength="255"
        autocomplete="email"
        class="input-field min-h-11 w-full px-3.5"
        :placeholder="t('settings.newEmail')"
        :aria-label="t('settings.newEmail')"
      />
      <input
        v-model="password"
        type="password"
        name="current"
        autocomplete="current-password"
        class="input-field min-h-11 w-full px-3.5"
        :placeholder="t('settings.currentPassword')"
        :aria-label="t('settings.currentPassword')"
      />
    </template>
    <template v-else>
      <p class="text-[12px] text-(--t2)">{{ t('login.verifySubtitle', { email }) }}</p>
      <input
        v-model="code"
        inputmode="numeric"
        name="code"
        maxlength="6"
        autocomplete="one-time-code"
        class="input-field min-h-11 w-full px-3.5"
        :placeholder="t('settings.deleteCode')"
        :aria-label="t('settings.deleteCode')"
      />
    </template>
    <p v-if="error" role="alert" class="text-[12px] text-red-400">{{ error }}</p>
    <div class="flex flex-wrap gap-2">
      <button type="submit" class="btn btn-primary min-h-11" :disabled="!ready || busy">
        {{ t(step === 'code' ? 'common.confirm' : 'login.sendCode') }}
      </button>
      <button v-if="step === 'code'" type="button" class="btn btn-ghost min-h-11" @click="step = 'address'">
        {{ t('common.back') }}
      </button>
      <button type="button" class="btn btn-ghost min-h-11" @click="close">{{ t('common.cancel') }}</button>
    </div>
  </form>
</template>
