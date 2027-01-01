import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import i18n from '../../i18n'
import EntryEditor from './EntryEditor.vue'

let w: VueWrapper
const ask = vi.fn(() => false)
const beneath = vi.fn()

beforeEach(async () => {
  i18n.global.locale.value = 'ru'
  vi.clearAllMocks()
  vi.stubGlobal('confirm', ask)
  document.body.innerHTML = '<button id="beneath"></button>'
  document.getElementById('beneath')!.addEventListener('click', beneath)
  w = mount(EntryEditor, {
    props: { text: 'Дорога', label: 'Название', line: true },
    global: { plugins: [i18n] },
    attachTo: document.body,
  })
  await flushPromises()
})
afterEach(() => {
  w.unmount()
  vi.unstubAllGlobals()
})

async function back() {
  history.back()
  for (let i = 0; i < 5; i++) await new Promise((resolve) => setTimeout(resolve))
}
const tapOutside = async () => document.getElementById('beneath')!.click()

it.each([
  ['Back', back],
  ['a tap outside', tapOutside],
])('%s closes it at once when nothing was changed', async (_name, leave) => {
  await leave()
  expect(ask).not.toHaveBeenCalled()
  expect(w.emitted('cancel')).toHaveLength(1)
  expect(beneath).not.toHaveBeenCalled()
})

it.each([
  ['Back', back],
  ['a tap outside', tapOutside],
])('%s asks about unsaved text, every time until it is given up', async (_name, leave) => {
  await w.get('input').setValue('Далека дорога')
  await leave()
  await leave()
  expect(ask).toHaveBeenCalledTimes(2)
  expect(w.emitted('cancel')).toBeUndefined()
  ask.mockReturnValueOnce(true)
  await leave()
  expect(w.emitted('cancel')).toHaveLength(1)
})

it('an optional text may be emptied, another one may not', async () => {
  const save = () => w.get('button[type="submit"]').attributes('disabled')
  await w.get('input').setValue('')
  expect(save()).toBeDefined()
  await w.setProps({ optional: true })
  expect(save()).toBeUndefined()
  await w.get('form').trigger('submit')
  expect(w.emitted('save')).toEqual([['']])
})
