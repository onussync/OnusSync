import {
  Bot,
  CheckCircle2,
  Database,
  LayoutDashboard,
  Shield,
  Workflow,
  type LucideIcon,
} from 'lucide-react'
import { useRef, useState, type KeyboardEvent } from 'react'
import { BRANDING } from '../config/branding'

type PreviewTab = 'overview' | 'knowledge' | 'assistants' | 'workflows'

const PREVIEW_TABS: { id: PreviewTab; label: string; icon: LucideIcon }[] = [
  { id: 'overview', label: 'Workspace Overview', icon: LayoutDashboard },
  { id: 'knowledge', label: 'Knowledge Base', icon: Database },
  { id: 'assistants', label: 'AI Assistants', icon: Bot },
  { id: 'workflows', label: 'Automation Rules', icon: Workflow },
]

const PANEL_ID = 'preview-panel'
const tabId = (id: PreviewTab) => `preview-tab-${id}`

function targetTabIndex(key: string, current: number, last: number): number | null {
  switch (key) {
    case 'ArrowDown':
    case 'ArrowRight':
      return current === last ? 0 : current + 1
    case 'ArrowUp':
    case 'ArrowLeft':
      return current === 0 ? last : current - 1
    case 'Home':
      return 0
    case 'End':
      return last
    default:
      return null
  }
}

export function ProductPreview() {
  const [activeTab, setActiveTab] = useState<PreviewTab>('overview')
  const tabRefs = useRef<(HTMLButtonElement | null)[]>([])
  const activeIndex = Math.max(
    0,
    PREVIEW_TABS.findIndex((t) => t.id === activeTab),
  )

  const onTabKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const next = targetTabIndex(event.key, activeIndex, PREVIEW_TABS.length - 1)
    if (next === null) return
    event.preventDefault()
    setActiveTab(PREVIEW_TABS[next].id)
    tabRefs.current[next]?.focus()
  }

  return (
    <section
      id="preview"
      className="border-y border-indigo-400/15 bg-navy-950 py-20 sm:py-24"
    >
      <div data-reveal className="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8">
        <div className="mx-auto max-w-2xl text-center">
          <p className="text-xs font-semibold uppercase tracking-widest text-electric-400">
            Product Preview
          </p>
          <h2 className="mt-2 text-3xl font-bold tracking-tight text-white sm:text-4xl">
            One workspace to manage knowledge, assistants, and tools
          </h2>
          <p className="mt-4 text-base text-slate-300">
            An illustrative preview of the {BRANDING.name} multi-tenant dashboard experience
            currently being built for business teams.
          </p>
        </div>

        <div className="mt-12 overflow-hidden rounded-2xl border border-indigo-400/25 bg-navy-850 shadow-2xl shadow-navy-950/90">
          {/* Window chrome */}
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-indigo-400/15 bg-navy-950 px-4 py-3 text-white sm:px-6">
            <div className="flex items-center gap-2">
              <span className="h-2.5 w-2.5 rounded-full bg-slate-600" />
              <span className="h-2.5 w-2.5 rounded-full bg-slate-600" />
              <span className="h-2.5 w-2.5 rounded-full bg-slate-600" />
              <span className="ml-2 text-xs font-medium text-slate-300">
                {BRANDING.name} Workspace
              </span>
            </div>
            <span className="rounded-full border border-indigo-400/25 bg-navy-900 px-2.5 py-0.5 text-[10px] font-medium text-slate-300">
              Illustrative preview
            </span>
          </div>

          <div className="grid lg:grid-cols-12">
            {/* Sidebar */}
            <aside className="min-w-0 border-b border-indigo-400/15 bg-navy-900 p-4 lg:col-span-3 lg:border-b-0 lg:border-r">
              <p className="px-2 text-[11px] font-semibold uppercase tracking-wider text-slate-400">
                Tenant Modules
              </p>
              <div
                role="tablist"
                aria-label="Workspace preview modules"
                onKeyDown={onTabKeyDown}
                className="mt-2 grid grid-cols-2 gap-1.5 sm:flex sm:flex-wrap lg:flex-col"
              >
                {PREVIEW_TABS.map((tab, index) => {
                  const Icon = tab.icon
                  const isActive = activeTab === tab.id
                  return (
                    <button
                      key={tab.id}
                      ref={(element) => {
                        tabRefs.current[index] = element
                      }}
                      id={tabId(tab.id)}
                      type="button"
                      role="tab"
                      aria-selected={isActive}
                      aria-controls={PANEL_ID}
                      tabIndex={isActive ? 0 : -1}
                      onClick={() => setActiveTab(tab.id)}
                      className={`inline-flex items-center gap-2.5 rounded-lg px-3 py-2 text-left text-xs font-semibold transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-electric-400 sm:text-sm ${
                        isActive
                          ? 'bg-indigo-600 text-white shadow-sm'
                          : 'text-slate-300 hover:bg-white/5 hover:text-white'
                      }`}
                    >
                      <Icon
                        className={`h-4 w-4 shrink-0 ${isActive ? 'text-white' : 'text-electric-400'}`}
                        aria-hidden="true"
                      />
                      <span>{tab.label}</span>
                    </button>
                  )
                })}
              </div>
            </aside>

            {/* Main illustrative canvas */}
            <div
              id={PANEL_ID}
              role="tabpanel"
              aria-labelledby={tabId(activeTab)}
              tabIndex={0}
              className="min-h-[300px] min-w-0 p-5 focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-electric-400 sm:p-8 lg:col-span-9"
            >
              <div key={activeTab} className="animate-fade-up">
                {activeTab === 'overview' && (
                  <div>
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex items-center gap-2.5">
                        <LayoutDashboard className="h-5 w-5 text-electric-400" />
                        <h3 className="text-lg font-bold text-white">
                          Multi-Tenant Control Plane
                        </h3>
                      </div>
                    </div>
                    <p className="mt-2 text-sm text-slate-300">
                      Centralized view for managing isolated tenant workspaces, knowledge indexing
                      pipelines, and assistant guardrails.
                    </p>

                    <div className="mt-6 grid gap-4 sm:grid-cols-3">
                      <div className="rounded-xl border border-slate-700/80 bg-navy-900/90 p-4">
                        <p className="text-xs font-semibold text-electric-400">Knowledge Isolation</p>
                        <p className="mt-1.5 text-sm font-bold text-white">
                          Per-Tenant Collections
                        </p>
                        <p className="mt-1 text-xs text-slate-400">
                          Scoped vector retrieval boundaries
                        </p>
                      </div>
                      <div className="rounded-xl border border-slate-700/80 bg-navy-900/90 p-4">
                        <p className="text-xs font-semibold text-electric-400">Assistant Runtime</p>
                        <p className="mt-1.5 text-sm font-bold text-white">
                          Grounded Responses
                        </p>
                        <p className="mt-1 text-xs text-slate-400">
                          Policy &amp; citation-backed replies
                        </p>
                      </div>
                      <div className="rounded-xl border border-slate-700/80 bg-navy-900/90 p-4">
                        <p className="text-xs font-semibold text-electric-400">Tool Governance</p>
                        <p className="mt-1.5 text-sm font-bold text-white">
                          Least-Privilege Access
                        </p>
                        <p className="mt-1 text-xs text-slate-400">
                          Validated inputs before execution
                        </p>
                      </div>
                    </div>
                  </div>
                )}

                {activeTab === 'knowledge' && (
                  <div>
                    <div className="flex items-center gap-2.5">
                      <Database className="h-5 w-5 text-electric-400" />
                      <h3 className="text-lg font-bold text-white">
                        RAG Knowledge Pipeline
                      </h3>
                    </div>
                    <p className="mt-2 text-sm text-slate-300">
                      Ingest business documentation, chunk content cleanly, and keep vector indexes
                      synchronized per tenant.
                    </p>
                    <div className="mt-5 space-y-2.5">
                      {[
                        'Service Catalog & Pricing Guidelines.pdf',
                        'Customer Support Escalation Policy.md',
                        'Onboarding & Operations FAQ.docx',
                      ].map((doc) => (
                        <div
                          key={doc}
                          className="flex items-center justify-between gap-3 rounded-xl border border-slate-700/80 bg-navy-900/90 px-4 py-3"
                        >
                          <span className="truncate text-sm font-medium text-slate-200">{doc}</span>
                          <span className="inline-flex shrink-0 items-center gap-1 rounded-full border border-sky-400/25 bg-sky-500/10 px-2.5 py-0.5 text-xs font-semibold text-sky-300">
                            <CheckCircle2 className="h-3 w-3" aria-hidden="true" />
                            Indexed
                          </span>
                        </div>
                      ))}
                    </div>
                  </div>
                )}

                {activeTab === 'assistants' && (
                  <div>
                    <div className="flex items-center gap-2.5">
                      <Bot className="h-5 w-5 text-electric-400" />
                      <h3 className="text-lg font-bold text-white">
                        Assistant Configuration &amp; Guardrails
                      </h3>
                    </div>
                    <p className="mt-2 text-sm text-slate-300">
                      Define persona, allowed topics, fallback behavior, and human handoff triggers
                      for each customer-facing assistant.
                    </p>
                    <div className="mt-5 grid gap-4 sm:grid-cols-2">
                      <div className="rounded-xl border border-slate-700/80 bg-navy-900/90 p-4">
                        <div className="flex items-center gap-2 text-sm font-semibold text-white">
                          <Shield className="h-4 w-4 text-electric-400" />
                          <span>Boundary Enforcement</span>
                        </div>
                        <p className="mt-1.5 text-xs leading-relaxed text-slate-300">
                          Assistants decline out-of-scope requests and escalate sensitive operations to
                          human staff.
                        </p>
                      </div>
                      <div className="rounded-xl border border-slate-700/80 bg-navy-900/90 p-4">
                        <div className="flex items-center gap-2 text-sm font-semibold text-white">
                          <Bot className="h-4 w-4 text-electric-400" />
                          <span>Channel-Ready Widget</span>
                        </div>
                        <p className="mt-1.5 text-xs leading-relaxed text-slate-300">
                          Embeddable web chat experience aligned with your business branding.
                        </p>
                      </div>
                    </div>
                  </div>
                )}

                {activeTab === 'workflows' && (
                  <div>
                    <div className="flex items-center gap-2.5">
                      <Workflow className="h-5 w-5 text-electric-400" />
                      <h3 className="text-lg font-bold text-white">
                        Planned Automation &amp; MCP Tooling
                      </h3>
                    </div>
                    <p className="mt-2 text-sm text-slate-300">
                      Connect structured tool calls so agents can verify availability, log requests,
                      and trigger downstream business workflows.
                    </p>
                    <div className="mt-5 grid gap-3 sm:grid-cols-3">
                      {[
                        { stage: '1. Validate', detail: 'Schema-checked tool inputs' },
                        { stage: '2. Authorize', detail: 'Scoped tenant permissions' },
                        { stage: '3. Audit', detail: 'Logged execution trace' },
                      ].map((item) => (
                        <div
                          key={item.stage}
                          className="rounded-xl border border-slate-700/80 bg-navy-900/90 p-3.5"
                        >
                          <p className="text-xs font-semibold text-electric-400">{item.stage}</p>
                          <p className="mt-1 text-xs text-slate-300">{item.detail}</p>
                        </div>
                      ))}
                    </div>
                    <div className="mt-4 rounded-xl border border-dashed border-indigo-400/40 bg-indigo-950/40 p-4 text-xs leading-relaxed text-indigo-200">
                      <strong>Roadmap Note:</strong> Autonomous multi-step workflows and external MCP
                      connectors are planned capabilities and will roll out incrementally with strict
                      schema validation.
                    </div>
                  </div>
                )}
              </div>
            </div>
          </div>
        </div>
      </div>
    </section>
  )
}
