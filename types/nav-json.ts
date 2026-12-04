// The JSON contract emitted to the deliverable zip as `nav.json`. Consumed by
// the Phase II client-site template's NavBar and Footer.

export type NavItem = {
  label: string
  url: string
  children?: NavItem[]  // up to two nesting levels (secondary + tertiary); nothing renders below tertiary
  sideNavOnly?: boolean  // template ≥ 2026.09.18: listed in the parent's side nav, never in header/footer dropdowns
}

export type NavJson = {
  primary: NavItem[]
  cta?: { label: string; url: string }  // header CTA button (optional)
}
