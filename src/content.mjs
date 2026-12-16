// Page copy. Every sentence here comes from the Figma page designs in
// "Native Agentic: design system" (Ja83afa7T8aErleEslAdHx), read 2026-11-30:
// home / Desktop 59:10, Title block 66:121, ledger / Desktop 77:526,
// 404 / Desktop 132:552 and 404 / Phone 132:727 (drawn 2026-11-30, PR #4 review R1.1).
// Facts (address, email, social links) are from AGENTS.md.

export const site = {
  name: "Native Agentic",
  lockup: "NativeAgentic",
  origin: "https://www.nativeagentic.com", // the served host: nativeagentic.com redirects here
  // Google Analytics 4: the NCV Ventures property's one shared web stream, which every Ventures site sends to and which tells them apart
  // by hostname (Parham, in chat, 2026-12-10; ncv-ecosystem governance/ANALYTICS_ROLLOUT.md). Public by design. Loaded on production
  // builds only (Vercel's VERCEL_ENV), behind a consent banner (src/layout.mjs): nothing loads until the visitor accepts. No other analytics.
  gaMeasurementId: "G-86MR27VR9W",
  plannedCompanyLine: "Native Agentic is a planned company, not yet formed. Inquiries route to North Castle Ventures.",
  contact: {
    org: "North Castle Ventures",
    web: "https://www.northcastleventures.com/contact#routing",
    address: "355 Main Street, Armonk, NY 10504",
    email: "info@northcastleventures.com",
  },
  social: [
    { label: "LinkedIn", href: "https://www.linkedin.com/company/111295177" },
    { label: "X", href: "https://twitter.com/nativeagentic" },
  ],
  legal: "© 2026 North Castle Ventures LLC · Text CC BY 4.0, code Apache-2.0",
};

export const nav = [
  { label: "Definition", href: "/#definition", key: "home" },
  { label: "Test", href: "/#test", key: "test" },
  { label: "Reading", href: "/#reading", key: "reading" },
  { label: "Specification", href: "/specification/brief", key: "specification" },
  { label: "Ledger", href: "/ledger", key: "ledger" },
];

export const home = {
  title: "What native agentic means",
  description:
    "An organization or system is native agentic when its records, permissions and audit trail let a person and an agent do the same work under the same rules, and the record shows which one acted.",
  definition: {
    term: "native agentic",
    text: "An organization or system is native agentic when its records, permissions and audit trail let a person and an agent do the same work under the same rules, and the record shows which one acted.",
    number: "1",
    asOf: "As of 2026-11-28",
  },
  actions: [
    { label: "Apply the test", href: "#test", kind: "primary" },
    { label: "Read the specification", href: "/specification/brief", kind: "secondary" },
  ],
  test: {
    number: "2",
    heading: "The test",
    intro:
      "Seven questions anyone can apply to an organization or system: a company, a building, a software project. A yes to all seven means its records let a person and an agent do the same work under the same rules, and show which one acted.",
    questions: [
      "Can a person and an agent each complete the same task through the same records and permissions?",
      "Does every action record which one acted, a person or an agent?",
      "When an agent acts, does the record show on whose authority?",
      "Are permissions granted to roles that a person or an agent can hold under the same rules?",
      "Is the record append-only, with corrections written as new rows that reference the earlier row?",
      "Can someone outside the operator read the record, or a faithful summary of it?",
      "Is the cost of each action recorded, whether a person or an agent did it?",
    ],
  },
  reading: {
    number: "3",
    heading: "Reading list",
    items: [
      {
        date: "2025-09-16",
        title: "Powering AI commerce with the new Agent Payments Protocol (AP2)",
        source: "Stavan Parikh and Rao Surapaneni, Google Cloud Blog",
        href: "https://cloud.google.com/blog/products/ai-machine-learning/announcing-agents-to-payments-ap2-protocol",
      },
      {
        date: "2025-10-07",
        title:
          "Identity Management for Agentic AI: The new frontier of authorization, authentication, and security for an AI agent world",
        source: "OpenID Foundation, Artificial Intelligence Identity Management Community Group (whitepaper)",
        href: "https://openid.net/new-whitepaper-tackles-ai-agent-identity-challenges/",
      },
      {
        date: "2026-03-27",
        title: "To Ban or not to Ban? How Open Source Projects Govern GenAI Contributions",
        source: "arXiv preprint 2603.26487",
        href: "https://arxiv.org/abs/2603.26487",
      },
    ],
  },
  commons: {
    number: "4",
    heading: "The commons",
    text: "The commons is where briefs are proposed, reviewed and recorded. Each brief follows the brief specification, and what happens to it is recorded in the ledger.",
    links: [
      { label: "Brief specification", href: "/specification/brief" },
      { label: "The ledger", href: "/ledger" },
    ],
  },
  notClaimed: [
    "The test is a set of questions, not an approval of any system.",
    "A yes describes the record, not how a system behaves.",
  ],
};

export const ledgerPage = {
  title: "Ledger",
  description:
    "The ledger records every brief, decision, run, review and cost in the commons, and whether a person or an agent acted. It is append-only.",
  phase0: {
    heading: "Phase 0",
    body: "The commons is in Phase 0 and no cycle has opened yet. Nothing on this page is a record until one does.",
  },
  empty: {
    label: "First cycle",
    heading: "No records yet",
    body: "No cycle has opened yet. When one does, each record appears here as a new row.",
  },
  example: {
    intro:
      "The cycle summary and rows below are sample data. They show how a cycle and its records are laid out; none of them is a record of the commons.",
    summary: {
      range: "2026-10-01 to 2026-10-31",
      id: "sample-cycle-A, closed",
      events: "128",
      person: "41 events, 1,230.00",
      agent: "87 events, 312.40",
      total: "1,542.40",
      closingHash: "9c41e07b",
    },
    caption: "Ledger events, sample cycle A",
    rows: [
      { seq: "1041", time: "2026-10-03 09:14:03Z", actor: "person", id: "sample-person-07", authority: "Own role: proposer", action: "proposed", subject: "sample-brief-A-004", cost: "0.00", hash: "9c41e0a7", prior: "1040" },
      { seq: "1042", time: "2026-10-05 09:20:47Z", actor: "person", id: "sample-person-12", authority: "Own role: reviewer", action: "reviewer_committed", subject: "sample-brief-A-004", cost: "0.00", hash: "5be2d913", prior: "1041" },
      { seq: "1043", time: "2026-10-12 11:02:19Z", actor: "agent", forRole: "steward", id: "sample-agent-05", authority: "Person: steward", action: "run_started", subject: "sample-brief-A-004", cost: "0.00", hash: "a07f3c58", prior: "1042" },
      { seq: "1044", time: "2026-10-12 14:02:11Z", actor: "agent", forRole: "steward", id: "sample-agent-05", authority: "Person: steward", action: "run_finished", subject: "sample-brief-A-004", cost: "4.12", hash: "3fa9c2e1", prior: "1043" },
      { seq: "1045", time: "2026-10-13 15:10:42Z", actor: "person", id: "sample-person-15", authority: "Own role: maintainer", action: "Correction of #1044: cost restated", correction: true, subject: "sample-brief-A-004", cost: "-0.40", hash: "b71e04d9", prior: "1044" },
    ],
  },
  howToRead: {
    marginLabel: "Columns",
    marginNote: "Actor, On whose authority, Hash, Prior",
    items: [
      {
        term: "Actor badges",
        badges: true,
        text: "Each row says in full whether a Person or an Agent acted. The word, the glyph, the badge form, the typeface and the row marker each carry that on their own; colour is a supporting cue. Neither actor is styled as more important.",
      },
      {
        term: "On whose authority",
        text: "This column names the authority the actor acted under: a person’s own role, a standing rule, or, when an agent acts for a person, that person’s role, shown as “Agent, for Person:” followed by that role, for example “Agent, for Person: steward”.",
      },
      {
        term: "Append-only corrections",
        text: "Rows are only ever added. A correction is a new row that references the row it corrects, and the earlier row stays as it was. In the example, row 1045 restates the cost of row 1044.",
      },
      {
        term: "Hashes",
        text: "Each row shows an 8-character hash of its record, with a copy control, and links to the prior event. A closed cycle summary shows the cycle’s closing hash.",
      },
    ],
  },
};

// Brief page (/ledger/briefs/<id>): fixed copy from design/pages/brief/copy.md (Figma
// "Pages: Brief", 137:988, exported 2026-11-30). Values come from the brief file and the ledger.
export const briefPage = {
  breadcrumb: [
    { label: "Ledger", href: "/ledger" },
    { label: "Briefs", href: "/ledger/briefs" },
  ],
  factsCaption: "Brief facts",
  facts: {
    id: "Brief id",
    repo: "Repository",
    kind: "Kind",
    proposer: "Proposer",
    reviewer: "Reviewer",
    budget: "Budget",
    licence: "Licence",
    state: "State",
  },
  notCommitted: "not yet committed",
  proposed: "(proposed)",
  carriedTo: "carried to",
  howToRead: {
    heading: "How to read this",
    body: "State names are the ledger's own. proposed: submitted. reviewer_committed: a reviewer has agreed to review the result. eligible: the reviewer approved the prompt. selected: the steward set aside its budget. running, run_finished: an agent run. pr_opened: a pull request is waiting for review. returned: the reviewer sent it back. awaiting_reviewer: its reviewer withdrew. merged, rejected, abandoned: finished.",
  },
  ledgerState: {
    heading: "Ledger state",
    body: "State comes from the ledger, not from the brief file. The budget is the cap recorded when the reviewer approved the prompt.",
  },
  sections: { doneWhen: "Done when", scope: "Scope", prompt: "Prompt", runs: "Runs and cost", record: "Record" },
  promptLabel: { lang: "TEXT", name: "prompt" },
  copy: "Copy",
  hashNote: "SHA-256 of this prompt, recorded when the reviewer approved it",
  notApproved: "Not yet approved.",
  runsCaption: "Runs and cost",
  runsColumns: ["Run", "Started (UTC)", "Finished (UTC)", "Model", "Metered cost (USD)", "Pull request"],
  budgetUsed: "Budget used (USD)",
  runsUsed: "Runs used:",
  noRuns: "No runs yet.",
  recordCaption: "Ledger events, brief",
  // Not in copy.md: shown in the State row when the ledger holds no record for the brief.
  noRecord: "No ledger record yet",
};

// Cycle report (/ledger/cycles/<cycle>): fixed copy from design/pages/cycle-report/copy.md
// (Figma "Pages: Cycle report", 137:4354, exported 2026-11-30). Values come from the ledger.
export const cycleReportPage = {
  breadcrumb: { label: "Ledger", href: "/ledger" },
  crumb: "Cycle",
  title: (cycle) => `Cycle ${cycle} report`,
  description: (cycle) => `Report for ledger cycle ${cycle}: briefs, reviewers, metered cost and reconciliation, read from the cycle's ledger file.`,
  factsCaption: "Cycle facts",
  facts: {
    phase: "Phase",
    briefs: "Briefs",
    pool: "Pool set by the steward",
    carriedIn: "Reservations carried in",
    poolNet: "Pool after carried reservations",
    carriedOut: "Reservations carried out",
    maintenance: "Maintenance share",
    cost: "Total metered cost",
    reconciliation: "Reconciliation",
  },
  phase0Note: "In Phase 0 the steward selects every brief and one committed reviewer approves each result.",
  maintenanceOff: "Off in Phase 0",
  reconciled: "Reconciled to provider usage",
  notReconciled: "Not reconciled",
  notReconciledLine: "Not yet matched to the provider's invoice.",
  sections: { briefs: "Briefs", reviewers: "Reviewers", values: "Value recorded for earlier merged briefs", releases: "Releases published" },
  briefsCaption: "Briefs",
  briefsColumns: ["Brief", "Title", "State at close", "Reviewer", "Metered cost (USD)", "Pull request"],
  carriedTo: "carried to",
  carriedNote: "Carried: the brief was still open when the cycle closed. Its unspent budget is the first claim on the next cycle's pool. A brief carries at most twice.",
  reviewersCaption: "Reviewers",
  reviewersColumns: ["Reviewer", "Capacity declared", "Briefs committed", "Reviews recorded", "Released or replaced", "Review hours"],
  valuesCaption: "Value records",
  valuesColumns: ["Brief", "Measure", "Value", "Source"],
  valuesOff: "None this cycle. Value records are off until a policy record switches them on.",
  releasesCaption: "Releases",
  releasesColumns: ["Release", "Brief", "Published (UTC)", "Released by", "Provenance"],
  noneThisCycle: "None this cycle.",
  sourceCallout: {
    heading: "Source of figures",
    body: "Every figure on this page is read from this cycle's ledger file. Nothing is entered by hand.",
  },
  // copy.md's empty text for review hours, also shown for any other field the ledger has no value for.
  notRecorded: "Not recorded",
  // The design's text for a reviewer with nothing released or replaced; also read out for an empty cell.
  none: "None",
  reportLink: (cycle) => `Cycle ${cycle} report`,
};

export const notFound = {
  title: "Page not found",
  body: "This page does not exist.",
  links: [
    { label: "Go to the home page", href: "/" },
    { label: "Read the brief specification", href: "/specification/brief" },
    { label: "Read the ledger", href: "/ledger" },
  ],
};
