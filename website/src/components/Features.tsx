import {
  Bot,
  Check,
  Cpu,
  Database,
  Lock,
  MessageSquareHeart,
  Plug,
  Search,
  Workflow,
  type LucideIcon,
} from 'lucide-react'
import type { ComponentType } from 'react'
import { FEATURES, type CapabilityStatus, type FeatureItem } from '../data/landing'

const ICON_MAP: Record<string, LucideIcon> = {
  'ai-assistants': Bot,
  rag: Database,
  'ai-agents': Cpu,
  'business-automation': Workflow,
  'customer-engagement': MessageSquareHeart,
  integrations: Plug,
}

const STATUS_STYLE: Record<CapabilityStatus, string> = {
  'Core Capability': 'border-accent/40 bg-accent/10 text-accent',
  'In Development': 'border-amber-500/40 bg-amber-500/10 text-amber-700 dark:text-amber-300',
  Planned: 'border-line bg-ink/5 text-ink-muted',
}

/* ---------- Decorative mini-visuals (hidden from screen readers) ---------- */

const RAG_CHUNKS = [
  { source: 'Refund Policy · §3', score: 0.92 },
  { source: 'Shipping FAQ · Returns', score: 0.81 },
  { source: 'Warranty Terms · §1', score: 0.74 },
]

function RagVisual() {
  return (
    <div className="rounded-xl border border-line bg-surface p-4">
      <div className="flex items-center gap-2 rounded-lg border border-line bg-surface px-3 py-2 text-xs text-ink-muted">
        <Search className="h-3.5 w-3.5 text-accent" />
        <span className="truncate">“What is your refund window?”</span>
      </div>
      <p className="mt-3 text-[10px] font-semibold uppercase tracking-wider text-ink-muted">
        Top matching chunks
      </p>
      <ul className="mt-2 space-y-2">
        {RAG_CHUNKS.map((chunk) => (
          <li key={chunk.source} className="text-xs">
            <div className="flex items-center justify-between gap-2 text-ink-muted">
              <span className="truncate">{chunk.source}</span>
              <span className="font-mono text-[11px] text-accent">
                {chunk.score.toFixed(2)}
              </span>
            </div>
            <div className="mt-1 h-1 rounded-full bg-line">
              <div
                className="h-1 rounded-full bg-accent"
                style={{ width: `${chunk.score * 100}%` }}
              />
            </div>
          </li>
        ))}
      </ul>
    </div>
  )
}

const ASSISTANT_RULES = [
  'Stay on business topics',
  'Cite the source document',
  'Escalate sensitive requests',
]

function AssistantVisual() {
  return (
    <div className="flex h-full flex-col justify-between gap-4 rounded-xl border border-line bg-surface p-4">
      <div>
        <p className="text-[10px] font-semibold uppercase tracking-wider text-ink-muted">Persona</p>
        <div className="mt-2 flex flex-wrap gap-1.5">
          {['Friendly', 'Concise', 'Formal'].map((tone, index) => (
            <span
              key={tone}
              className={`rounded-md px-2.5 py-0.5 text-[11px] font-medium ${
                index === 0
                  ? 'bg-accent text-canvas'
                  : 'border border-line text-ink-muted'
              }`}
            >
              {tone}
            </span>
          ))}
        </div>
      </div>
      {/* Only shown where the tile is two rows tall (lg), to fill that extra height. */}
      <div className="hidden lg:block">
        <p className="text-[10px] font-semibold uppercase tracking-wider text-ink-muted">
          Sample reply
        </p>
        <p className="mt-2 rounded-xl rounded-bl-sm border border-line bg-surface px-3 py-2 text-xs leading-relaxed text-ink">
          Happy to help! You can return items within 30 days of delivery.
        </p>
      </div>
      <div>
        <p className="text-[10px] font-semibold uppercase tracking-wider text-ink-muted">
          Guardrails
        </p>
        <ul className="mt-2 space-y-2">
          {ASSISTANT_RULES.map((rule) => (
            <li
              key={rule}
              className="flex items-center justify-between gap-2 text-xs text-ink-muted"
            >
              <span>{rule}</span>
              {/* Static "on" toggle */}
              <span className="relative h-4 w-7 shrink-0 rounded-full bg-accent">
                <span className="absolute right-0.5 top-0.5 h-3 w-3 rounded-full bg-canvas" />
              </span>
            </li>
          ))}
        </ul>
      </div>
    </div>
  )
}

const TOOL_CHIPS = ['CRM', 'Calendar', 'Webhooks', 'MCP server']

function IntegrationsVisual() {
  return (
    <div className="rounded-xl border border-line bg-surface p-4">
      <div className="flex items-center gap-2 text-xs text-ink-muted">
        <span className="flex h-7 w-7 items-center justify-center rounded-lg bg-accent text-canvas">
          <Bot className="h-3.5 w-3.5" />
        </span>
        <span className="h-px flex-1 bg-line" />
        <span className="text-[10px] font-semibold uppercase tracking-wider text-ink-muted">
          Scoped access
        </span>
      </div>
      <div className="mt-3 grid grid-cols-2 gap-2">
        {TOOL_CHIPS.map((tool) => (
          <span
            key={tool}
            className="flex items-center gap-1.5 rounded-lg border border-line bg-surface px-2.5 py-1.5 text-xs text-ink-muted"
          >
            <Lock className="h-3 w-3 text-accent" />
            {tool}
          </span>
        ))}
      </div>
    </div>
  )
}

/* ---------- Bento layout ---------- */

interface TileConfig {
  /** Grid span (1 col mobile, 2 cols sm, 3 cols lg). */
  span: string
  /** Direction of text vs visual inside the tile. */
  inner?: string
  /** Text column sizing. */
  text?: string
  /** Visual column sizing. */
  visualBox?: string
  Visual?: ComponentType
}

const SIDE_BY_SIDE = 'sm:flex-row sm:items-center sm:gap-8'
const SIDE_VISUAL = 'sm:w-[46%] sm:shrink-0'

/**
 * Display order and size of each tile; a feature missing here renders as a standard tile.
 * lg: RAG (2 cols) + Assistants (2 rows) / Agents, Engagement / Automation, Integrations (2 cols).
 * sm: visual tiles and Automation take the full width so no row is left with a hole.
 */
const BENTO: Record<string, TileConfig> = {
  rag: { span: 'sm:col-span-2', inner: SIDE_BY_SIDE, visualBox: SIDE_VISUAL, Visual: RagVisual },
  'ai-assistants': {
    span: 'sm:col-span-2 lg:col-span-1 lg:row-span-2',
    inner: `${SIDE_BY_SIDE} lg:flex-col lg:items-stretch lg:gap-6`,
    text: 'lg:flex-none',
    visualBox: `${SIDE_VISUAL} lg:w-auto lg:flex-1`,
    Visual: AssistantVisual,
  },
  'ai-agents': { span: '' },
  'customer-engagement': { span: '' },
  'business-automation': { span: 'sm:col-span-2 lg:col-span-1' },
  integrations: {
    span: 'sm:col-span-2',
    inner: SIDE_BY_SIDE,
    visualBox: SIDE_VISUAL,
    Visual: IntegrationsVisual,
  },
}

const BENTO_ORDER = Object.keys(BENTO)

function bentoRank(feature: FeatureItem): number {
  const index = BENTO_ORDER.indexOf(feature.id)
  return index === -1 ? BENTO_ORDER.length : index
}

const ORDERED_FEATURES = [...FEATURES].sort((a, b) => bentoRank(a) - bentoRank(b))

function FeatureTile({ feature }: { feature: FeatureItem }) {
  const Icon = ICON_MAP[feature.id] ?? Bot
  const { span, inner = '', text = '', visualBox = '', Visual } = BENTO[feature.id] ?? { span: '' }

  return (
    <article
      className={`group relative flex min-w-0 overflow-hidden rounded-xl border border-line bg-surface p-6 transition duration-300 hover:-translate-y-0.5 hover:border-ink-muted  motion-reduce:transition-none motion-reduce:hover:translate-y-0 ${span}`}
    >
      <div className={`relative flex w-full min-w-0 flex-col gap-6 ${inner}`}>
        <div className={`flex min-w-0 flex-1 flex-col ${text}`}>
          <div className="flex items-start justify-between gap-3">
            <div className="flex h-11 w-11 items-center justify-center rounded-xl border border-line bg-surface text-accent transition-colors group-hover:bg-accent group-hover:text-canvas">
              <Icon className="h-5 w-5" />
            </div>
            <span
              className={`whitespace-nowrap rounded-md border px-2.5 py-0.5 text-[11px] font-semibold ${STATUS_STYLE[feature.status]}`}
            >
              {feature.status}
            </span>
          </div>

          <h3 className="mt-5 text-lg font-bold text-ink">{feature.title}</h3>
          <p className="mt-2 flex-1 text-sm leading-relaxed text-ink-muted">
            {feature.description}
          </p>

          <ul className="mt-5 space-y-2 border-t border-line pt-4">
            {feature.highlights.map((highlight) => (
              <li
                key={highlight}
                className="flex items-center gap-2 text-xs font-medium text-ink-muted"
              >
                <Check className="h-3.5 w-3.5 shrink-0 text-accent" />
                <span>{highlight}</span>
              </li>
            ))}
          </ul>
        </div>

        {Visual && (
          <div aria-hidden="true" className={`min-w-0 ${visualBox}`}>
            <Visual />
          </div>
        )}
      </div>
    </article>
  )
}

const STATUS_ORDER: CapabilityStatus[] = ['Core Capability', 'In Development', 'Planned']

export function Features() {
  const statusCounts = STATUS_ORDER.map((status) => ({
    status,
    count: ORDERED_FEATURES.filter((feature) => feature.status === status).length,
  }))

  return (
    <section id="features" className="relative bg-canvas py-20 sm:py-24">
      <div data-reveal className="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8">
        <div className="max-w-2xl">
          <p className="text-xs font-semibold uppercase tracking-widest text-accent">
            What it does
          </p>
          <h2 className="mt-2 text-3xl font-bold tracking-tight text-ink sm:text-4xl">
            The parts that make it work
          </h2>
          <p className="mt-4 text-base text-ink-muted">
            Answers from your documents and separate setups per business are ready now. Task automation
            and tool connections are being built in stages.
          </p>

          <ul
            aria-label="Capability roadmap summary"
            className="mt-6 flex flex-wrap items-center gap-2"
          >
            {statusCounts.map(({ status, count }) => (
              <li
                key={status}
                className={`inline-flex items-center gap-1.5 rounded-md border px-3 py-1 text-xs font-semibold ${STATUS_STYLE[status]}`}
              >
                <span>{count}</span>
                <span>{status}</span>
              </li>
            ))}
          </ul>
        </div>

        <div className="mt-12 grid grid-flow-dense gap-5 sm:grid-cols-2 lg:grid-cols-3">
          {ORDERED_FEATURES.map((feature) => (
            <FeatureTile key={feature.id} feature={feature} />
          ))}
        </div>
      </div>
    </section>
  )
}
