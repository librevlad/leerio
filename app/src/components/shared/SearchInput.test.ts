import { expect, it } from 'vitest'
import { mount } from '@vue/test-utils'
import SearchInput from './SearchInput.vue'

it('the "/" key is shown only where there is a keyboard', () => {
  expect(
    mount(SearchInput, { props: { modelValue: '' } })
      .get('kbd')
      .classes(),
  ).toContain('pointer-coarse:hidden')
})
