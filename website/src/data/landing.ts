export type CapabilityStatus = 'Core Capability' | 'In Development' | 'Planned'

export interface NavItem {
  label: string
  href: string
}

export interface FeatureItem {
  id: string
  title: string
  description: string
  status: CapabilityStatus
  highlights: string[]
}

export interface WorkflowStep {
  step: string
  title: string
  description: string
  detail: string
}

export interface IndustrySolution {
  id: string
  industry: string
  summary: string
  useCases: string[]
  /** Sample customer question, shown as a chat bubble (no surrounding quotes). */
  examplePrompt: string
  /** Sample grounded assistant reply to examplePrompt. Illustrative only. */
  exampleReply: string
  /** Knowledge source the sample reply cites. */
  exampleSource: string
}

export const NAV_ITEMS: NavItem[] = [
  { label: 'Home', href: '#home' },
  { label: 'Features', href: '#features' },
  { label: 'Solutions', href: '#solutions' },
  { label: 'Pricing', href: '#pricing' },
]

export const FEATURES: FeatureItem[] = [
  {
    id: 'ai-assistants',
    title: 'Assistants that sound like you',
    description:
      'Set up an assistant for each business with its own tone, topics, and limits. It stays on what you allow.',
    status: 'Core Capability',
    highlights: ['Separate setup per business', 'Your tone and guardrails'],
  },
  {
    id: 'rag',
    title: 'Answers from your documents',
    description:
      'Upload policies, FAQs, and price lists. The assistant finds the right passage and answers from it, and shows where the answer came from.',
    status: 'Core Capability',
    highlights: ['Search across your documents', 'Every answer shows its source'],
  },
  {
    id: 'ai-agents',
    title: 'Assistants that get things done',
    description:
      'Beyond answering questions, an assistant can walk through several steps, check the details, and complete a task. A person can step in at any point.',
    status: 'In Development',
    highlights: ['Multi-step tasks', 'Hand-off to a person'],
  },
  {
    id: 'business-automation',
    title: 'Less repetitive work',
    description:
      'Handle intake, routing, scheduling, and follow-ups automatically, with rules for when to ask for approval.',
    status: 'Planned',
    highlights: ['Start on an event', 'Approval and escalation rules'],
  },
  {
    id: 'customer-engagement',
    title: 'On your website, any hour',
    description:
      'Add a chat widget to your site so visitors get answers and leave their details, with the whole conversation saved.',
    status: 'In Development',
    highlights: ['Embeddable chat widget', 'Full conversation history'],
  },
  {
    id: 'integrations',
    title: 'Connects to your tools',
    description:
      'Link the assistant to your CRM, calendar, and internal APIs. Each connection gets only the access it needs.',
    status: 'Planned',
    highlights: ['MCP-ready tool connections', 'Limited, per-tool access'],
  },
]

export const WORKFLOW_STEPS: WorkflowStep[] = [
  {
    step: '01',
    title: 'Add your knowledge',
    description:
      'Upload your policies, service lists, procedures, and help articles. They stay in your own private space.',
    detail: 'Searchable in seconds',
  },
  {
    step: '02',
    title: 'Set up the assistant',
    description:
      'Choose its tone, what it can and cannot talk about, and when it should pass a conversation to your team.',
    detail: 'Matches how you work',
  },
  {
    step: '03',
    title: 'Connect your tools',
    description:
      'Give it access to booking and business systems it can use, and nothing more.',
    detail: 'Only the access it needs',
  },
  {
    step: '04',
    title: 'Go live',
    description:
      'Put it on your website to answer questions and collect requests, while you keep an eye on every conversation.',
    detail: 'You stay in control',
  },
]

export const INDUSTRY_SOLUTIONS: IndustrySolution[] = [
  {
    id: 'hospitality',
    industry: 'Hospitality',
    summary:
      'Handle guest inquiries around check-in policies, amenities, local recommendations, and booking requests around the clock.',
    useCases: [
      'Room & amenity Q&A grounded in property guides',
      'Pre-arrival concierge & policy assistance',
      'Structured special-request intake for front desk teams',
    ],
    examplePrompt: 'What time is late check-out available, and do you offer airport shuttle pickup?',
    exampleReply:
      'Late check-out until 1:00 PM is free on request, subject to availability. Our airport shuttle runs hourly from 6:00 AM to 10:00 PM, and I can add a pickup to your booking.',
    exampleSource: 'Guest Services Guide · Check-out & Transport',
  },
  {
    id: 'healthcare',
    industry: 'Healthcare',
    summary:
      'Guide patients through clinic hours, preparation instructions, insurance FAQs, and appointment routing with clear guardrails.',
    useCases: [
      'Non-diagnostic clinic & preparation guidance',
      'Department & specialist routing workflows',
      'Strict policy boundaries with human escalation',
    ],
    examplePrompt: 'Which documents should I bring for my first physical therapy visit?',
    exampleReply:
      'Please bring a photo ID, your insurance card, and any referral from your doctor. Arriving 15 minutes early gives you time to complete the intake forms.',
    exampleSource: 'New Patient Checklist · Physical Therapy',
  },
  {
    id: 'retail',
    industry: 'Retail & E-Commerce',
    summary:
      'Help shoppers compare products, check return policies, and resolve order questions using up-to-date catalog knowledge.',
    useCases: [
      'Catalog & specification discovery via RAG',
      'Return, warranty, and shipping policy clarity',
      'Guided escalation for order modifications',
    ],
    examplePrompt: 'Do you have waterproof trail shoes in stock, and what is your 30-day return policy?',
    exampleReply:
      'Yes, our waterproof trail shoes are in stock in sizes 7 to 12. Unworn items can be returned within 30 days of delivery for a full refund.',
    exampleSource: 'Product Catalog · Returns Policy §2',
  },
  {
    id: 'education',
    industry: 'Education',
    summary:
      'Support prospective students, learners, and staff with admissions timelines, course prerequisites, and campus resources.',
    useCases: [
      'Admissions & enrollment deadline assistance',
      'Course syllabus & prerequisite lookup',
      'Student services & advising triage',
    ],
    examplePrompt: 'What are the prerequisites for the Data Engineering certificate program?',
    exampleReply:
      'You need Intro to Python and SQL Fundamentals, or equivalent experience approved by a program advisor. I can connect you with an advisor if you are unsure.',
    exampleSource: 'Program Catalog · Data Engineering',
  },
  {
    id: 'other',
    industry: 'Professional & Other Businesses',
    summary:
      'Adaptable multi-tenant workspaces for agencies, SaaS teams, and service providers looking to standardize support and intake.',
    useCases: [
      'Client onboarding & SOP knowledge assistants',
      'Service tier & scope qualification',
      'Internal team knowledge search',
    ],
    examplePrompt: 'How does your onboarding timeline work for multi-location teams?',
    exampleReply:
      'Multi-location onboarding usually takes two to three weeks: a kickoff call, one setup session per location, and a shared review before launch.',
    exampleSource: 'Client Onboarding SOP · Timeline',
  },
]
