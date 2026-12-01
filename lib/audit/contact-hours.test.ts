import { describe, expect, it } from 'vitest'
import {
  extractFaxes,
  extractHoursLines,
  hoursLinesToRecord,
  openingHoursToRecord,
  parseOpeningHoursText,
} from './contact-hours'

describe('contact-hours', () => {
  it('extracts labelled fax numbers only', () => {
    expect(extractFaxes('Tel (555) 111-2222 Fax: (555) 111-3333 F: 555').dedicated).toEqual(['(555) 111-3333'])
    expect(extractFaxes('Fax # 555.111.4444').dedicated).toEqual(['555.111.4444'])
    expect(extractFaxes('Phone/Fax: (555) 111-5555')).toEqual({ dedicated: [], shared: ['(555) 111-5555'] })
    expect(extractFaxes('Tel & Fax 555.111.6666').shared).toEqual(['555.111.6666'])
  })

  it('extracts hours lines and ignores ambiguous ranges', () => {
    expect(extractHoursLines('Hours Mon-Fri 9am-5pm, Sat 10:00-2:00, Sun Closed')).toEqual([
      'Mon-Fri: 9am-5pm',
      'Sat: 10:00-2:00',
      'Sun: Closed',
    ])
    expect(extractHoursLines('Join us Monday 1-2 for a webinar')).toEqual([])
  })

  it('builds the display record from lines', () => {
    expect(hoursLinesToRecord(['Monday – Friday: 8:00 am – 5:00 pm', 'Saturday: Closed'])).toEqual({
      'Monday – Friday': '8:00 am – 5:00 pm',
      Saturday: 'Closed',
    })
  })

  it('parses schema.org openingHours text and renders it', () => {
    const spec = parseOpeningHoursText('Mo-Fr 08:00-17:30')
    expect(spec).toEqual({ dayOfWeek: ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday'], opens: '08:00', closes: '17:30' })
    expect(openingHoursToRecord([spec!])).toEqual({ 'Monday – Friday': '8 am – 5:30 pm' })
  })
})

describe('openingHoursToRecord midnight', () => {
  it('renders a 24:00 close as 12 am', () => {
    expect(openingHoursToRecord([{ dayOfWeek: ['Friday'], opens: '18:00', closes: '24:00' }])).toEqual({ Friday: '6 pm – 12 am' })
  })
})
