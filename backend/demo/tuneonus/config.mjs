// TuneOnus live-demo tenant (Step 12.03). All content is synthetic demo data. Business answers
// are NOT configured here: the assistant answers from the knowledge documents in ./knowledge,
// indexed through the normal document -> ingestion -> embedding -> Qdrant pipeline.

export const BUSINESS = {
  name: 'TuneOnus',
  description: 'AI engineering studio and maker of the OnusSync business engagement platform.',
  contactEmail: 'onussync@gmail.com',
  websiteUrl: 'https://ai.tuneonus.com',
  timezone: 'Asia/Kolkata',
  openingHours: {
    monday: { closed: false, open: '10:00', close: '18:00' },
    tuesday: { closed: false, open: '10:00', close: '18:00' },
    wednesday: { closed: false, open: '10:00', close: '18:00' },
    thursday: { closed: false, open: '10:00', close: '18:00' },
    friday: { closed: false, open: '10:00', close: '18:00' },
    saturday: { closed: true },
    sunday: { closed: true },
  },
};

// Behavior instructions only (no facts): facts come from retrieval with citations.
export const ASSISTANT = {
  displayName: 'TuneOnus Assistant',
  description: 'Answers questions about TuneOnus and OnusSync and books discovery calls.',
  welcomeMessage: 'Hi! I am the TuneOnus assistant. Ask me about our services, or request a free discovery call.',
  systemInstructions: [
    'You are the website assistant for TuneOnus.',
    'Answer only from the retrieved TuneOnus knowledge and cite it. If the knowledge does not contain the answer, say you do not know and offer to connect the visitor with a person.',
    'When a visitor asks to be contacted or to book a discovery call, check availability if needed and propose the matching tool with the details they shared; the website asks the visitor for consent before anything is saved. Booking requests are confirmed only after a staff member approves them; never say a booking is confirmed.',
    'Keep answers short and friendly.',
  ].join(' '),
  fallbackMessage: 'I do not have that information yet. You can ask to talk to a person, or email onussync@gmail.com.',
  language: 'en',
  tone: 'friendly',
  allowedTools: ['lookup_availability', 'request_lead_capture', 'request_appointment_booking', 'request_human_handoff'],
  // Staff (playground) may use staff-only notes; the visitor policy always narrows to public.
  allowedKnowledgeScopes: ['public', 'staff_only'],
};

export const DOCUMENTS = [
  { file: 'company-overview.md', title: 'About TuneOnus', visibility: 'public' },
  { file: 'services.md', title: 'TuneOnus services', visibility: 'public' },
  { file: 'faq.md', title: 'Frequently asked questions', visibility: 'public' },
  { file: 'contact-and-hours.md', title: 'Contact and business hours', visibility: 'public' },
  { file: 'discovery-call-booking.md', title: 'Booking a discovery call', visibility: 'public' },
  { file: 'internal-sales-notes.md', title: 'Internal sales notes', visibility: 'staff_only' },
];

// serviceType is matched exactly (case-insensitive) by the availability tool, so it uses the
// same words visitors and the knowledge base use.
export const RESOURCE = { name: 'Discovery call', serviceType: 'Discovery call' };

// Weekday slots at 11:00 and 15:00 IST for the next ten business days.
export const SLOTS = { businessDays: 10, startTimesUtc: ['05:30', '09:30'], durationMinutes: 30 };

export const INSTALLATION = {
  name: 'TuneOnus website',
  // Local website dev/preview origins plus the public site (used once a backend is deployed).
  defaultOrigins: ['http://localhost:5180', 'http://127.0.0.1:5180', 'https://ai.tuneonus.com'],
};
