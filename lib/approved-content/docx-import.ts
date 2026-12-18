import mammoth from 'mammoth'
import TurndownService from 'turndown'

export const MAX_DOCX_BYTES = 10 * 1024 * 1024

export interface ConvertedDocx {
  title: string | null
  body: string
  warnings: string[]
}

function tableToMarkdown(table: HTMLTableElement): string {
  const rows = Array.from(table.querySelectorAll('tr')).map((tr) =>
    Array.from(tr.querySelectorAll('th, td')).map((c) =>
      (c.textContent ?? '').replace(/\s+/g, ' ').replace(/\|/g, '\\|').trim(),
    ),
  )
  if (!rows.length) return ''
  const width = Math.max(...rows.map((r) => r.length))
  const pad = (r: string[]) => [...r, ...Array(width - r.length).fill('')]
  const [head, ...rest] = rows.map(pad)
  return [
    `| ${head.join(' | ')} |`,
    `| ${head.map(() => '---').join(' | ')} |`,
    ...rest.map((r) => `| ${r.join(' | ')} |`),
  ].join('\n')
}

// .docx → markdown. Headings, lists, links, bold/italic and tables survive;
// images are dropped (library articles are text; clients get their own images).
export async function docxToMarkdown(buffer: Buffer): Promise<ConvertedDocx> {
  const { value: html, messages } = await mammoth.convertToHtml(
    { buffer },
    { convertImage: mammoth.images.imgElement(async () => ({ src: '' })) },
  )
  const td = new TurndownService({ headingStyle: 'atx', bulletListMarker: '-', codeBlockStyle: 'fenced' })
  td.remove(['img'])
  td.addRule('table', {
    filter: 'table',
    replacement: (_content, node) => `\n\n${tableToMarkdown(node as HTMLTableElement)}\n\n`,
  })
  const md = td.turndown(html).replace(/\n{3,}/g, '\n\n').trim()
  const { title, body } = splitTitle(promoteBoldHeadings(md))
  return {
    title,
    body,
    warnings: messages.filter((m) => m.type === 'warning').map((m) => m.message).slice(0, 10),
  }
}

// Word authors often style headings as bold paragraphs instead of Heading
// styles, so mammoth emits `**Heading**` lines. A short paragraph that is bold
// from start to end (and not a sentence) becomes a `##` heading; a numbered
// one becomes `###`.
const BOLD_LINE = /^\*\*([^*\n]{1,150})\*\*$/
export function promoteBoldHeadings(md: string): string {
  return md
    .split('\n\n')
    .map((para) => {
      const m = BOLD_LINE.exec(para.trim())
      if (!m) return para
      const text = m[1].trim()
      if (!text || /[.!?]$/.test(text)) return para
      // "1. Permitted Purpose" under "The Four-Part Test" is a sub-heading.
      return /^\d+\\?\.\s/.test(text) ? `### ${text}` : `## ${text}`
    })
    .join('\n\n')
}

// A leading H1 or H2 (a promoted bold first line is H2) is the
// title, not body: posts carry the title in front matter.
export function splitTitle(md: string): { title: string | null; body: string } {
  const m = /^#{1,2}\s+(.+)(?:\n+|$)/.exec(md)
  if (!m) return { title: null, body: md }
  const title = m[1].replace(/\*\*/g, '').trim()
  if (!title) return { title: null, body: md }
  return { title, body: md.slice(m[0].length).trim() }
}
