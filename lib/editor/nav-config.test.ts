import { describe, expect, it } from 'vitest'
import { parseNavJson, serializeNavJson } from './nav-config'

describe('sideNavOnly round trip', () => {
  it('keeps the side-nav-only flag on children through parse and serialize', () => {
    const text = JSON.stringify({
      primary: [{ label: 'About', url: '/about', children: [{ label: 'Ann Lee', url: '/about/ann-lee', sideNavOnly: true }] }],
    })
    const nav = parseNavJson(serializeNavJson(parseNavJson(text)))
    expect(nav.primary[0].children?.[0]).toEqual({ label: 'Ann Lee', url: '/about/ann-lee', sideNavOnly: true })
  })
})
