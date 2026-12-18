import { describe, expect, it } from 'vitest'
import { promoteBoldHeadings, splitTitle } from './docx-import'

const DOC = `**Exploring the Relationship Between Design-Build and the R&E Credit**

For construction companies with design-build capabilities, the credit applies.

**The Four-Part Test**

Under the four-part test, all four parts need to be met.

**1\\. Permitted Purpose**

To pass this test, a company **must** develop a component.

**This whole paragraph is bold and is a sentence.**`

describe('docx import headings and title', () => {
  it('promotes bold-only paragraphs to headings and takes the first as the title', () => {
    const { title, body } = splitTitle(promoteBoldHeadings(DOC))
    expect(title).toBe('Exploring the Relationship Between Design-Build and the R&E Credit')
    expect(body.startsWith('For construction companies')).toBe(true)
    expect(body).toContain('\n\n## The Four-Part Test\n\n')
    expect(body).toContain('\n\n### 1\\. Permitted Purpose\n\n')
    expect(body).toContain('a company **must** develop')
    expect(body).toContain('**This whole paragraph is bold and is a sentence.**')
  })

  it('keeps a real H1 as the title', () => {
    expect(splitTitle('# Title here\n\nBody text.')).toEqual({ title: 'Title here', body: 'Body text.' })
  })

  it('returns no title when the document starts with body text', () => {
    expect(splitTitle('Plain opening paragraph.\n\n## Later').title).toBeNull()
  })
})
