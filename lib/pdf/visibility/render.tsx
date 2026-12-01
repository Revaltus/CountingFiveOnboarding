import { renderToBuffer } from '@react-pdf/renderer'
import type { VisibilityNarrative, VisibilityResult } from '@/lib/visibility/types'
import type { ResultsLayer } from '@/lib/visibility/results-types'
import { VisibilityPdf } from './VisibilityPdf'

export async function renderVisibilityPdf(
  result: VisibilityResult,
  narrative: VisibilityNarrative,
  firmName: string,
  results: ResultsLayer | null = null
): Promise<Buffer> {
  return renderToBuffer(<VisibilityPdf result={result} narrative={narrative} firmName={firmName} results={results} />)
}
