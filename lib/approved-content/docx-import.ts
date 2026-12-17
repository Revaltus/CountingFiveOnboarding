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
  let md = td.turndown(html).replace(/\n{3,}/g, '\n\n').trim()

  // A leading H1 is the title, not body (posts carry the title in front matter).
  let title: string | null = null
  const h1 = /^#\s+(.+)\n+/.exec(md)
  if (h1) {
    title = h1[1].trim()
    md = md.slice(h1[0].length).trim()
  }
  return {
    title,
    body: md,
    warnings: messages.filter((m) => m.type === 'warning').map((m) => m.message).slice(0, 10),
  }
}
