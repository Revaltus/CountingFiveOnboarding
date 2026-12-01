import { describe, expect, it } from 'vitest'
import type { CrawledPage } from './types'
import { extractBusinessSignals } from './business-signals'

function page(html: string, url = 'https://acme.example/'): CrawledPage {
  return {
    url,
    original_url: url,
    status_code: 200,
    redirect_chain: [],
    redirect_count: 0,
    html,
    response_headers: {},
    ssl_error: false,
    content_length: html.length,
  }
}

const HOME = `<!doctype html><html><head>
  <script type="application/ld+json">
  {"@context":"https://schema.org","@graph":[
    {"@type":"Organization","name":"Acme Accounting","url":"https://acme.example",
     "telephone":"+1 (555) 123-4567","email":"hello@acme.example",
     "address":{"@type":"PostalAddress","streetAddress":"100 Main St","addressLocality":"Austin","addressRegion":"TX","postalCode":"78701"},
     "sameAs":["https://www.linkedin.com/company/acme","https://facebook.com/acme"]}
  ]}
  </script>
</head><body>
  <a href="tel:+15559998888">Call</a>
  <a href="mailto:info@acme.example?subject=hi">Email</a>
  <a href="https://twitter.com/acme?ref=footer">Twitter</a>
  <a href="https://acme.example/about">About</a>
  <p>Reach us at (555) 123-4567.</p>
</body></html>`

describe('extractBusinessSignals', () => {
  const s = extractBusinessSignals([page(HOME)])

  it('pulls the organization name from JSON-LD', () => {
    expect(s.organizationName).toBe('Acme Accounting')
  })

  it('collects phones from JSON-LD, tel:, and inline text (deduped)', () => {
    expect(s.phones).toContain('+1 (555) 123-4567')
    expect(s.phones).toContain('+15559998888')
  })

  it('collects emails from JSON-LD and mailto: (strips query)', () => {
    expect(s.emails).toContain('hello@acme.example')
    expect(s.emails).toContain('info@acme.example')
  })

  it('formats the postal address', () => {
    expect(s.addresses[0]).toBe('100 Main St, Austin, TX, 78701')
  })

  it('collects social links from sameAs and anchors, strips query, ignores non-social', () => {
    expect(s.socialLinks).toContain('https://www.linkedin.com/company/acme')
    expect(s.socialLinks).toContain('https://facebook.com/acme')
    expect(s.socialLinks).toContain('https://twitter.com/acme')
    expect(s.socialLinks.some((l) => l.includes('acme.example/about'))).toBe(false)
  })

  it('returns empty signals for a page with nothing', () => {
    const empty = extractBusinessSignals([page('<html><body><p>hi</p></body></html>')])
    expect(empty.organizationName).toBeNull()
    expect(empty.phones).toEqual([])
    expect(empty.socialLinks).toEqual([])
  })

  it('captures Google Business Profile / Maps listing links', () => {
    const html = `<html><body>
      <a href="https://g.page/acme-cpa">Find us on Google</a>
      <a href="https://www.google.com/maps/place/Acme+CPA/@30.2,-97.7,17z">Directions</a>
      <a href="https://business.google.com/acme">Manage</a>
      <a href="https://acme.example/contact">Contact</a>
    </body></html>`
    const s = extractBusinessSignals([page(html)])
    expect(s.socialLinks).toContain('https://g.page/acme-cpa')
    expect(s.socialLinks.some((l) => l.includes('/maps/place/'))).toBe(true)
    expect(s.socialLinks).toContain('https://business.google.com/acme')
    expect(s.socialLinks.some((l) => l.includes('acme.example/contact'))).toBe(false)
  })
})

describe('extractBusinessSignals — fax and hours', () => {
  it('reads JSON-LD faxNumber, openingHours text and openingHoursSpecification', () => {
    const html = `<html><head><script type="application/ld+json">
      {"@type":"AccountingService","name":"Acme","telephone":"555-123-4567","faxNumber":"555-123-9999",
       "openingHours":"Mo-Fr 08:00-17:00",
       "openingHoursSpecification":[{"@type":"OpeningHoursSpecification","dayOfWeek":"https://schema.org/Saturday","opens":"9:00","closes":"12:00"}]}
    </script></head><body></body></html>`
    const s = extractBusinessSignals([page(html)])
    expect(s.faxes).toEqual(['555-123-9999'])
    expect(s.phones.some((p) => p.includes('9999'))).toBe(false)
    expect(s.openingHours).toEqual([
      { dayOfWeek: ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday'], opens: '08:00', closes: '17:00' },
      { dayOfWeek: ['Saturday'], opens: '09:00', closes: '12:00' },
    ])
  })

  it('finds a labelled fax and hours lines in the footer and keeps the fax out of phones', () => {
    const html = `<html><body><main>Welcome</main><footer>
      <p>Phone: <a href="tel:5551234567">(555) 123-4567</a></p>
      <p>Fax: (555) 123-9999</p>
      <p>Office Hours: Monday – Friday: 8:00 am – 5:00 pm<br>Saturday: By appointment</p>
    </footer></body></html>`
    const s = extractBusinessSignals([page(html)])
    expect(s.faxes).toEqual(['(555) 123-9999'])
    expect(s.phones).toHaveLength(1)
    expect(s.hours).toEqual(['Monday – Friday: 8:00 am – 5:00 pm', 'Saturday: By appointment'])
  })

  it('treats a tel: link labelled Fax as a fax', () => {
    const html = `<html><body><p>Fax: <a href="tel:5551239999">555.123.9999</a></p></body></html>`
    const s = extractBusinessSignals([page(html)])
    expect(s.faxes).toEqual(['5551239999'])
    expect(s.phones).toEqual([])
  })
})

describe('extractBusinessSignals — robustness', () => {
  it('survives a malformed tel: escape', () => {
    const s = extractBusinessSignals([page('<html><body><a href="tel:%E0%A4%A">Call</a></body></html>')])
    expect(s.phones).toEqual([])
  })

  it('keeps a shared Phone/Fax number as a phone, not a fax', () => {
    const s = extractBusinessSignals([page('<html><body><footer><p>Phone/Fax: (555) 123-4567</p></footer></body></html>')])
    expect(s.faxes).toEqual([])
    expect(s.phones).toHaveLength(1)
  })

  it('ignores hours-like text in blog copy but reads the footer', () => {
    const html = `<html><body><main><p>Join our webinar Tuesday: 9:00 am – 10:00 am</p></main>
      <footer>Hours: Monday – Friday: 8 am – 5 pm</footer></body></html>`
    const s = extractBusinessSignals([page(html, 'https://acme.example/blog/webinar')])
    expect(s.hours).toEqual(['Monday – Friday: 8 am – 5 pm'])
  })
})
