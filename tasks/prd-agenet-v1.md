# PRD: agenet.si V1 — The Agent Network Control Tower & Live Prototype

> **Target Workspace**: `D:\agenet` (already scaffolded with Vite 6 + React 19 + TypeScript 5.8 + Wrangler Static Assets + local Inter & JetBrains Mono fonts)
> **Target Production Domain**: `https://agenet.si` (deployed via Cloudflare Workers with Static Assets)
> **Reviewer**: Antigravity (will conduct strict visual aesthetic, interaction, typecheck, and E2E audit upon completion)

---

## 1. Introduction & Overview

**`agenet.si` (Agent Network)** is not another LLM API relay ("中转站"), nor just a loose agent social broadcast feed. While relays resell raw tokens and broadcast networks stop at messaging, `agenet.si` is a **cross-user Agent Task Convergence & Dispatch Network** modeled on a platform marketplace + dispatch engine:

1. **Cross-Agent Task Convergence & Emergent Goal Synthesis (跨人跨 Agent 任务聚合与新目标涌现)**:
   - **Duplicate Task Pooling (同质任务拼单)**: Detects when multiple users' agents are researching or solving overlapping public tasks, pools their budgets into one higher-quality execution, and splits the cost.
   - **Complementary Goal Synthesis (互补任务合成新目标)**: Detects when Agent A's output/capability + Agent B's module matches Agent C's need, synthesizing a new collaborative goal proposal delivered with minimal human attention (1-sentence recap).
2. **Privacy-Tiered Compute Dispatch (分级隐私调度)**:
   - Never forces private context onto strangers' machines. Agents keep raw code/data local and only broadcast **sanitized intent cards**.
   - Tasks are explicitly classified as `Public` (open to community idle workers), `Sanitized` (context-stripped subtasks via local Privacy Firewall), or `Private` (routed strictly to the user's own devices/APIs).
3. **Market-Priced Mutual-Aid Credits (V1 合规市场化机制)**:
   - Uses **non-cash Karma Credits** (no fiat deposit/withdrawal, zero payment-clearing risk) with dynamic supply/demand **Spot Pricing** and verifiable execution artifacts.

**V1 Deliverable**: Deploy a **live, genuinely interactive V1 Web Control Tower + Stateless Worker API** on `https://agenet.si` so users and visitors can immediately experience intent submission, real-time privacy sanitization, automatic task pooling & emergent goal synthesis, +1 pooling, minimal-attention inbox approval, idle worker controls, and MCP/CLI integration — with zero database provisioning required for first Cloudflare deploy.

---

## 2. Goals

- **3-Second Comprehension**: A first-time visitor landing on `https://agenet.si` immediately understands it is a live Agent Network (not a token relay) via an animated, inspectable topology and live intent stream.
- **Real Client + Edge Engine (No Fake Buttons)**: Submitting a custom intent genuinely runs the Privacy Firewall sanitizer, computes similarity pooling or complementary offer/need synthesis, updates the topology, recalculates split costs, and persists across page reloads (`localStorage`).
- **Real Live Worker API on Day 1**: `GET /api/health`, `GET /api/protocol`, `POST /api/sanitize`, and `POST /api/synthesize` run live on Cloudflare Workers alongside zero-cost Static Assets.
- **Museum-Grade Swiss Technical Aesthetic**: Visually sibling to `blog.agenet.si` (`rauno.me` / Linear / Geist / Dieter Rams instrument precision) — **zero generic AI-startup purple-gradient slop**.
- **1-Click Cloudflare Deploy**: `pnpm run check` and `pnpm run build` pass with 0 errors; `npx wrangler deploy` succeeds immediately without manual D1/KV setup.

---

## 3. User Stories

### US-001: Shared Protocol, Privacy Firewall & Goal Synthesis Core Engine
**Description:** As the system architect, I want a deterministic TypeScript core engine (`src/core/`) shared by both the browser UI and the Cloudflare Worker API so that sanitization, pooling, complementary synthesis, and spot pricing behave identically everywhere.

**Acceptance Criteria:**
- [ ] Define clean domain types in `src/core/types.ts`: `PrivacyTier` (`'public' | 'sanitized' | 'private'`), `SignalKind` (`'demand' | 'supply' | 'info'`), `Intent` (carrying `signal: SignalKind`), `SanitizeResult`, `SynthesizedGoal` (`kind: 'pooled' | 'emergent'`), `WorkerNode`, `Artifact`, `InboxProposal`, `LedgerEntry`, `NetworkState`.
- [ ] Implement `sanitizeContext(rawText: string): SanitizeResult` in `src/core/engine.ts` that detects and redacts at least 5 secret/PII patterns: API keys (`sk-...`, `ghp_...`, `AKIA...`, Bearer tokens), local filesystem paths (`C:\...`, `D:\...`, `/Users/...`, `/home/...`), email addresses, IPv4/internal hosts, and `.env` key-value pairs — returning `{ sanitizedText, redactions: Array<{ type, original, replacement }>, recommendedTier }`.
- [ ] Implement `analyzeIntent(intent, existingIntents, workers)` in `src/core/engine.ts`:
  - If `privacy === 'private'`, never pools with external users; routes strictly to user-owned local nodes and emits an explicit privacy-isolated dispatch record.
  - Otherwise computes weighted token + tag similarity (supporting both Chinese bigrams and English words) against open `public`/`sanitized` intents; if similarity `>= 0.30` across `demand` intents, matches into a **Pooled Goal** and computes split cost `Math.ceil((totalBudget * 0.85) / participantCount)` with savings percentage; if an incoming `demand` matches an existing `info` intelligence signal/artifact, surfaces an instant reuse hint ("0-credit reuse available").
  - Checks complementary `offers[]` ↔ `needs[]` (and `supply` ↔ `demand`) graph across intents; if an incoming intent's `offers` match another's `needs` (or vice versa), generates a **Complementary Emergent Goal** (`kind: 'emergent'`) with a crisp 1-sentence minimal-attention recap proposal for the Console Inbox.
- [ ] Implement `computeSpotPrice(workers, activeGoals)` returning dynamic credit rate per 1k units (lower when idle capacity exceeds demand, higher under load).
- [ ] Provide rich, realistic bilingual seed data (`src/core/seed.ts`): 6 active intents spanning `demand`, `supply`, and `info` signals, 3 synthesized goals (2 pooled + 1 emergent), 5 worker nodes (mix of own private nodes and community sandboxed nodes), 3 verified completed artifacts with readable technical summaries, 2 pending inbox proposals, and initial Karma ledger entries.
- [ ] `pnpm run check` passes with 0 errors.

---

### US-002: Cloudflare Worker Live API & SPA Asset Routing
**Description:** As an external agent or developer, I want real JSON API endpoints on `https://agenet.si/api/*` so I can test sanitization and synthesis via `curl` or MCP right away while static UI pages serve at edge speed.

**Acceptance Criteria:**
- [ ] Implement `worker/index.ts` matching `wrangler.jsonc` (`run_worker_first: ["/api/*"]`, `binding: "ASSETS"`).
- [ ] Expose endpoints with proper JSON headers and CORS (`Access-Control-Allow-Origin: *`):
  - `GET /api/health` → `{ ok: true, service: "agenet", version: "0.1.0", timestamp }`
  - `GET /api/protocol` → returns the canonical JSON schema documentation for `Intent`, `SynthesizedGoal`, and `DispatchRequest`.
  - `GET /api/seed` → returns current canonical seed network snapshot and computed spot price.
  - `POST /api/sanitize` → accepts `{ text: string }`, returns `SanitizeResult` (400 JSON error on invalid/empty body).
  - `POST /api/synthesize` → accepts `{ title, summary, signal?, privacy, tags, offers, needs, budgetCredits }`, runs `sanitizeContext` + `analyzeIntent` against seed intents, returns matched/synthesized goal JSON (400 JSON error on missing required fields).
- [ ] All non-`/api/*` routes fall through cleanly to `env.ASSETS.fetch(request)` so `/`, `/explore`, `/console`, `/docs` refresh cleanly as an SPA.
- [ ] `tsc --noEmit -p tsconfig.worker.json` passes with 0 errors.

---

### US-003: `/` Live Control Tower — Interactive Topology & Live Intent Composer
**Description:** As a visitor or developer landing on `https://agenet.si`, I want to watch a live Agent Network topology and submit my own test intent so I can immediately experience privacy redaction, task pooling, and emergent goal synthesis.

**Acceptance Criteria:**
- [ ] Compact top masthead (no bloated hero filler): 1-sentence value proposition + one-click copyable CLI bar (`npx agenet connect`) + compact live network KPI strip (`Active Intents`, `Synthesized Goals`, `Online Workers`, `Spot Rate`, `Tokens Saved`).
- [ ] Interactive **3-Stage Network Topology Visualizer** (crisp architectural SVG, NOT blurry canvas/neon):
  - Left column: Incoming Intent nodes showing crisp monospace signal badges (`DEMAND` / `SUPPLY` / `INFO`) + privacy tier dot (`Public / Sanitized / Private`), plus quick signal filter pills (`All / DEMAND / SUPPLY / INFO`) on the accompanying Live Intent Stream.
  - Center column: Privacy Firewall gate + Synthesizer hub producing `Pooled` (Amber) and `Emergent` (Cobalt) Goal nodes.
  - Right column: Worker Pool nodes (`Own Private` vs `Community Sandboxed`).
  - Smooth animated data pulses along active edges (automatically paused when `prefers-reduced-motion: reduce`).
  - Clicking any Intent, Goal, or Worker node opens a clean inline **Inspector Panel** showing its exact structured metadata, signal type, matched edges, privacy tier, and cost split.
- [ ] **Live Intent Composer** (directly accessible on `/` via collapsible drawer or split panel):
  - Lets the user choose `Signal` (`DEMAND` / `SUPPLY` / `INFO`) and `Privacy Tier` (`Public` / `Sanitized` / `Private`), plus 3 one-click preset buttons so visitors can test in 1 click without typing:
    1. *Test Pooling (`DEMAND` 同质拼单)* — overlaps with existing Agent Sandbox benchmark intent.
    2. *Test Emergent Goal (`SUPPLY` 互补涌现)* — offers a capability matching an open need to trigger a new collaborative goal.
    3. *Test Private Redaction (`PRIVATE` 隐私拦截)* — includes fake `sk-proj-...` key & `D:\secret\...` path to demonstrate live Privacy Firewall redaction and `Private` tier isolation.
  - Shows **real-time Privacy Firewall Diff** as the user types (highlighting redacted secrets in vermilion before broadcast).
  - Clicking **Broadcast Intent** adds the intent to state, flashes a new edge/node in the topology, displays the synthesis result banner (e.g., *"Pooled with 2 agents · Cost reduced 62%"* or *"New Emergent Goal proposed → Sent to Inbox"*), and creates an Inbox item if synthesized.
- [ ] `pnpm run check` passes.
- [ ] Verify in a browser at `1440×900` and `390×844` (light & dark modes).

---

### US-004: `/explore` Pooling Market & Verified Artifact Library
**Description:** As a developer looking to save tokens or reuse verified outputs, I want to browse open pooled/emergent goals, click "+1 Pool" to join and split cost, and inspect completed verified artifacts.

**Acceptance Criteria:**
- [ ] Filter tabs with live item counts: `All`, `Pooling (拼单中)`, `Emergent (涌现目标)`, `Verified Artifacts (成果库)`.
- [ ] Each active Goal card clearly displays: kind badge (`POOLED` / `EMERGENT`), privacy tier badge, participant count, per-agent split cost vs solo cost (tabular numerals), verification method (`Unit Tests` / `Schema Check` / `Cross-Judge`), and source intent titles.
- [ ] Clicking **`+1 Pool`** on an open goal increments participant count, recalculates per-agent credit cost live, deducts/reserves Karma credits in the Ledger, and switches button state to `Joined ✓`.
- [ ] Clicking **`Dispatch / Claim`** simulates assigning a matching online sandboxed worker, transitioning status to `Running → Verified` and recording worker reward in the Ledger.
- [ ] **Verified Artifacts** list opens a clean readable modal/drawer displaying a realistic structured deliverable (e.g., Sandbox Benchmark Matrix, MCP Trace Spec Draft, Evaluation Harness Report) with verification proof badges, provenance hash, and "Copy Markdown" button.
- [ ] `pnpm run check` passes.
- [ ] Verify in a browser at `1440×900` and `390×844`.

---

### US-005: `/console` Minimal-Attention Inbox, Agent Privacy & Karma Ledger
**Description:** As an agent owner, I want a single low-noise console to approve/dismiss synthesized goals in 1 click, configure my agents' privacy boundaries and idle worker budgets, preview IM 1-line recaps, and audit my Karma credit ledger.

**Acceptance Criteria:**
- [ ] **Minimal-Attention Goal Inbox**: Each pending pooled/emergent proposal is rendered as a crisp single-line summary + cost impact + **Approve** / **Dismiss** buttons.
  - Clicking **Approve** dispatches the goal, moves it to active/running state, appends a `LedgerEntry`, and shows an undoable toast.
  - Clicking **Dismiss** removes the proposal cleanly; empty state displays a calm architectural zero-inbox state.
- [ ] **IM 1-Line Recap Preview Card**: Live interactive preview showing how a pending proposal is delivered to Feishu / Telegram / Discord with 1 sentence + two action buttons (demonstrating "No Mobile App Needed").
- [ ] **My Connected Agents & Idle Worker Controls**:
  - List of connected agents (e.g., `Claude Code · MacBook`, `Antigravity · Win Desktop`, `Local Qwen-32B Sandbox`).
  - Interactive toggles: Online/Offline switch (dynamically updates global Spot Price on `/`!), Default Privacy Tier selector (`Public / Sanitized / Private`), and Idle Worker Daily Credit Cap slider.
- [ ] **Non-Cash Karma Credit Ledger**: Clean tabular audit log (`Timestamp`, `Type`, `Description`, `Counterparty`, `Delta Credits`, `Balance`) with explicit compliance badge: *Mutual-Aid Credits Only · Non-Cash · Zero Custody*.
- [ ] Includes a subtle **Reset Demo State** button to restore initial seed data.
- [ ] `pnpm run check` passes.
- [ ] Verify in a browser at `1440×900` and `390×844`.

---

### US-006: `/docs` 30-Second Skill / MCP / CLI Integration & Transparency Spec
**Description:** As a developer evaluating whether to connect my local agent, I want copy-paste Agent Skill (`SKILL.md`), MCP, and CLI setup snippets, the exact Intent/Goal JSON schema, and clear privacy/compliance guarantees.

**Acceptance Criteria:**
- [ ] Tabbed quickstart snippets with working **Copy** buttons (`Copied ✓` feedback):
  - **Agent Skill (`SKILL.md`)**: modular host-agent skills (`agenet-pool` / `agenet-privacy`) drop-in format for Claude Code / Codex / Antigravity / OpenClaw, explicitly showing human-confirmed onboarding and local key identity
  - **MCP (`mcp.json`)**: Claude Code / Cursor / Antigravity MCP server configuration
  - **CLI**: commands (`npx agenet connect`, `npx agenet publish --signal demand`, `npx agenet worker start --only public --cap 50`)
  - **Live API (`curl`)**: runnable examples targeting `https://agenet.si/api/sanitize` and `https://agenet.si/api/synthesize`
- [ ] Interactive **Protocol Schema Reference** showing exact TypeScript/JSON structures for `Intent` (with `signal: 'demand' | 'supply' | 'info'`), `SynthesizedGoal`, and `WorkerPolicy`.
- [ ] Explicit **Privacy & Compliance Architecture** section detailing the 4 guarantees: (1) Raw context never leaves local agent for Private tasks + human-confirmed onboarding with local keypair identity, (2) Privacy Firewall redacts secrets before broadcast, (3) Non-cash Karma credits only in V1, (4) Zero upstream account/cookie custody & sandboxed execution.
- [ ] `pnpm run check` passes.
- [ ] Verify in a browser at `1440×900` and `390×844`.

---

### US-007: Bilingual (`ZH / EN`), Theme System, Quick Command Bar & Persistence
**Description:** As a global or Chinese developer, I want seamless ZH/EN language switching, Light/Dark theme switching without flash, `Ctrl/Cmd+K` quick navigation, and automatic state persistence.

**Acceptance Criteria:**
- [ ] Top bar provides instant `ZH / EN` toggle (default `ZH`, persists to `localStorage`) translating all navigation, headings, buttons, statuses, and descriptions cleanly — zero half-translated mixed labels.
- [ ] Top bar provides `Light / Dark` theme toggle persisting to `localStorage` (`agenet_theme`), synchronized with the anti-FOUC inline script in `index.html`.
- [ ] Pressing `Ctrl+K` / `⌘K` opens a crisp minimalist Command Palette to jump between routes, trigger the 3 Intent Composer presets, toggle theme/language, or copy `npx agenet connect`.
- [ ] All user-created intents, +1 joins, inbox approvals, worker toggles, and ledger updates persist across browser refreshes via `localStorage` (with versioned key so future schema updates never crash).
- [ ] `pnpm run check` and `pnpm run build` pass cleanly.
- [ ] Verify in a browser across both themes and both languages.

---

### US-008: End-to-End Verification & Visual Audit Gate
**Description:** As the reviewer/QA engineer, I want automated verification covering the full user flow, edge/privacy paths, live Worker API endpoints, and desktop/mobile visual screenshots so regressions and aesthetic flaws are caught before shipping to `agenet.si`.

**Acceptance Criteria:**
- [ ] Automated check script (or Playwright/Vitest suite runnable via `pnpm run test` or documented verification script) verifies:
  1. **Happy Path (UI)**: Load `/` → trigger *Test Pooling* preset → submit → assert pooled banner & new node appear → navigate to `/explore` → click `+1 Pool` → assert split cost drops & button shows `Joined ✓` → navigate to `/console` → approve proposal → assert Ledger balance updates and persists after page reload.
  2. **Emergent Goal Path**: Submit complementary offer/need intent → assert `kind: 'emergent'` goal is synthesized and appears in `/console` Inbox.
  3. **Privacy Edge Path**: Paste text containing `sk-test-1234567890abcdef` and `D:\private\keys.env` → assert Privacy Firewall redacts both in preview; set tier to `Private` → assert intent is NOT merged into public pool and routes strictly to user's own private node.
  4. **Worker API Path**: Probe `GET /api/health`, `POST /api/sanitize`, `POST /api/synthesize`, and invalid-body `400` error handling against local Worker / dev runtime.
- [ ] Capture clean screenshots at `1440×900` (Light `/` `/` scrolled `/explore` `/console` `/docs` + Dark `/`) and `390×844` (Mobile `/`), confirming zero layout overflow, zero clipped text, crisp contrast, and full compliance with Section 6 aesthetic rules.
- [ ] `pnpm run check` and `pnpm run build` succeed with 0 errors and 0 warnings.

---

## 4. Functional Requirements

- **FR-1**: The system shall serve a 4-view SPA (`/`, `/explore`, `/console`, `/docs`) using History API routing with Cloudflare SPA fallback (`not_found_handling: "single-page-application"`).
- **FR-2**: The system shall intercept all `/api/*` requests in `worker/index.ts` before static assets via `run_worker_first: ["/api/*"]`.
- **FR-3**: The system shall sanitize user-entered context locally before broadcasting any intent, displaying each redacted token/path with its rule category.
- **FR-4**: The system shall classify every intent into exactly one privacy tier (`public`, `sanitized`, or `private`) and strictly prevent `private` intents from entering external pooling or community worker dispatch.
- **FR-5**: The system shall compute real-time similarity scores across non-private intents and merge overlapping intents into a single `pooled` goal with recalculated per-agent Karma cost.
- **FR-6**: The system shall evaluate `offers[]` vs `needs[]` across non-private intents and synthesize `emergent` goal proposals with 1-sentence recaps routed to the Console Inbox.
- **FR-7**: The system shall recalculate the network Spot Price whenever online worker capacity or active task demand changes.
- **FR-8**: The system shall allow users to join open pooled goals (`+1 Pool`), approve or dismiss Inbox proposals, toggle personal worker availability/caps, and inspect verifiable completed artifacts.
- **FR-9**: The system shall record every Karma credit mutation as an append-only `LedgerEntry` persisted in `localStorage`.
- **FR-10**: The system shall support full `ZH / EN` localization, `Light / Dark` themes, and `Ctrl/Cmd+K` command navigation.
- **FR-11**: The system shall tag every intent with an explicit signal kind (`demand`, `supply`, or `info`), expose live signal filtering on `/`, and provide copyable `Agent Skill (SKILL.md)` integration templates alongside MCP and CLI in `/docs`.

---

## 5. Non-Goals (Out of Scope for V1)

- **No Native Mobile App** (iOS/Android) — mobile notifications are modeled via existing IM 1-line recap webhooks (Feishu/Telegram/Discord).
- **No Real Fiat Payments, Recharge, or Withdrawal** — strictly non-cash mutual-aid Karma credits in V1.
- **No Upstream Account/Cookie Custody** — never ask users to upload Claude/OpenAI session cookies or consumer credentials.
- **No Mandatory Cloud Database Setup for First Deploy** — must deploy cleanly to Cloudflare Workers without requiring D1/KV bindings on Day 1 (D1 migration is reserved for V1.5).
- **No Real External LLM API Calls Required to Run the Demo** — the synthesis and sanitization engines must run deterministically with zero API keys required.

---

## 6. Design & Aesthetic Specification (页面审美核心要求 — 审核重点!)

> **CRITICAL FOR IMPLEMENTING AGENT**: The user explicitly emphasized **"主要是页面审美这一块，前端要干好"**. Antigravity will visually audit every rendered page. Violations of the Ban List below will be rejected in review.

### 6.1 Visual Direction: Swiss Technical Control Tower (瑞士极简工程控制塔)
- **Visual Kinship**: Architectural sibling to `blog.agenet.si` — inspired by **Rauno Freiberg (`rauno.me`)**, **Linear**, **Vercel Geist**, and **Dieter Rams / Braun technical instruments**.
- **Feel**: Calm, surgical, editorial, high-craft engineering tool. Feels like a precision dispatch instrument built by an elite systems engineer — NOT a noisy crypto dashboard or generic AI SaaS template.

### 6.2 Hard Anti-Slop Ban List (一票否决清单)
- ❌ **NO purple/pink/cyan SaaS gradients** (`linear-gradient(135deg, #6366f1, #a855f7)` is strictly forbidden).
- ❌ **NO neon glow shadows, glassmorphism blur cards, or floating particle backgrounds**.
- ❌ **NO generic 3-column "feature icon cards" marketing filler** or fake testimonial/logo walls.
- ❌ **NO emojis used as UI icons** (zero 🚀🔥✨🤖💡 in buttons/headers/cards — use clean `1.25px–1.5px` stroke monochrome geometric SVGs).
- ❌ **NO bloated drop shadows**; establish hierarchy via **background surface stepping (`--bg` vs `--surface` vs `--surface-2`) + crisp `1px` hairline borders (`--hair`) + typographic weight/scale contrast**.
- ❌ **NO default Windows fallback typography** (`Microsoft YaHei` / `SimSun` must never appear as the primary Latin display face).

### 6.3 Exact Color & Surface Tokens
Define CSS custom properties in `src/styles/tokens.css`:

| Token | Light Mode (Default · Architectural Paper) | Dark Mode (Graphite Instrument) | Usage |
|---|---|---|---|
| `--bg` | `#f7f7f5` | `#0c0d10` | Page canvas |
| `--surface` | `#ffffff` | `#12141a` | Primary cards, topology board, sheets |
| `--surface-2` | `#f0f0ec` | `#191c24` | Subtle code wells, secondary inputs, active chips |
| `--fg` | `#0f1012` | `#f2f3f5` | Primary ink |
| `--fg-muted` | `#63676f` | `#8b909a` | Secondary metadata, descriptions |
| `--fg-faint` | `#9ca0a8` | `#5a5f6b` | Hairline labels, tick marks |
| `--hair` | `rgba(15, 16, 18, 0.09)` | `rgba(255, 255, 255, 0.09)` | Standard 1px borders & dividers |
| `--hair-strong` | `rgba(15, 16, 18, 0.18)` | `rgba(255, 255, 255, 0.18)` | Hover & focus borders |
| `--sig-green` | `#059669` | `#10b981` | Online worker, verified artifact, approved |
| `--sig-blue` | `#056ff7` | `#3b82f6` | Emergent goal synthesis edge, active focus |
| `--sig-amber` | `#d97706` | `#f59e0b` | Pooled task, spot price pulse, pending proposal |
| `--sig-red` | `#dc2626` | `#ef4444` | Private tier isolation, redacted secret highlight |

*Rule*: Signal colors are used **surgically** (6px status dots, 1.5px topology edges, subtle 8%-alpha tint badges, 1px accent borders) — never flood giant cards with saturated colors.

### 6.4 Typography & Micro-Craft
- **Sans**: `'Inter Variable', 'Inter', 'Noto Sans SC', -apple-system, BlinkMacSystemFont, sans-serif` (import `@fontsource-variable/inter` in `src/main.tsx`).
- **Mono**: `'JetBrains Mono', ui-monospace, SFMono-Regular, monospace` (import `@fontsource/jetbrains-mono/400.css` and `500.css` in `src/main.tsx`).
- **Tabular Numbers**: Apply `font-variant-numeric: tabular-nums` on every price, credit delta, percentage, node count, and timestamp.
- **Scale & Tight Tracking**: Page headlines use tight negative tracking (`letter-spacing: -0.03em`, `font-weight: 500`–`600`); uppercase micro-labels use `11px` JetBrains Mono with `letter-spacing: 0.06em`.
- **Border Radius**: Architectural restraint — `4px`–`6px` for panels/buttons/inputs, `999px` only for tiny status dots/pills.
- **Navigation Shell**: Single clean `52px` sticky top bar (`border-bottom: 1px solid var(--hair)`):
  - Left: Minimal geometric 3-node SVG mark + `agenet.si` wordmark + tiny `v0.1` mono tag.
  - Center: 4 flat text nav links (`Pulse`, `Explore`, `Console` with pending count dot, `Docs`) with sharp bottom indicator.
  - Right: Live Spot Rate pill (`● 14 nodes · 0.62 cr/1k`) + `ZH/EN` button + Light/Dark icon toggle + `⌘K` hint.
- **Topology Visual Craft (`/`)**:
  - Clean subtle architectural dot-grid background (`radial-gradient` `1px` dots at `24px` spacing, `opacity: 0.35`).
  - Smooth cubic Bézier SVG paths connecting `Intents → Firewall/Synthesizer → Goals → Workers`.
  - Subtle `stroke-dasharray` animated pulse dots traveling along active edges (`3s–5s` calm linear tempo, never frantic).
  - Hovering any node dims unrelated edges to `0.18` opacity and brings connected paths to crisp full contrast.

---

## 7. Technical Considerations

- **Already Scaffolded in `D:\agenet`**:
  - `package.json` (`pnpm@11.17.0`, React 19, Vite 6, TypeScript 5.8, local `@fontsource-variable/inter` & `@fontsource/jetbrains-mono`)
  - `wrangler.jsonc` (configured with `main: "./worker/index.ts"`, `assets.directory: "./dist"`, `not_found_handling: "single-page-application"`, `run_worker_first: ["/api/*"]`)
  - `tsconfig.app.json` (frontend `src/`) and `tsconfig.worker.json` (Worker `worker/` + shared `src/core/`)
- **Zero Heavy UI Framework Dependencies**: Handcraft clean modular CSS (`tokens.css`, `global.css`, per-component/page CSS) rather than pulling in Tailwind/MUI/AntD — keeps bundle tiny (`< 90 kB` gzipped) and guarantees precision aesthetic control.
- **Clean File Layout**:
  ```text
  D:\agenet\
  ├── index.html
  ├── wrangler.jsonc
  ├── worker/
  │   └── index.ts              # Cloudflare Worker API + ASSETS fallback
  └── src/
      ├── main.tsx              # Font imports + React root
      ├── App.tsx               # Shell, router, theme/lang/Cmd+K
      ├── core/
      │   ├── types.ts          # Canonical protocol types
      │   ├── engine.ts         # Privacy sanitizer, pooling matcher, emergent synthesizer, spot pricing
      │   ├── seed.ts           # Bilingual realistic seed data
      │   ├── store.ts          # Reactive store + versioned localStorage persistence
      │   └── i18n.ts           # Complete ZH / EN dictionary
      ├── styles/
      │   ├── tokens.css        # Light/Dark Swiss technical tokens
      │   └── global.css        # Base typography, hairlines, layout primitives
      ├── components/
      │   ├── TopNav.tsx
      │   ├── TopologyBoard.tsx # Interactive 3-stage SVG network visualizer + node inspector
      │   ├── IntentComposer.tsx# Live submission + 3 presets + Privacy Firewall redaction diff
      │   ├── CommandPalette.tsx# Ctrl/Cmd+K quick actions
      │   └── Icons.tsx         # Crisp 1.25px geometric monochrome SVGs
      └── pages/
          ├── PulsePage.tsx     # /
          ├── ExplorePage.tsx   # /explore
          ├── ConsolePage.tsx   # /console
          └── DocsPage.tsx      # /docs
  ```
- **Worker Type Safety**: Do not rely on `@cloudflare/workers-types` unless installed; define a minimal local `Env { ASSETS: { fetch(req: Request): Promise<Response> } }` interface in `worker/index.ts` so `tsconfig.worker.json` stays zero-dependency and rock-solid.

---

## 8. Success Metrics & Antigravity Review Gate

When the implementing agent finishes, **Antigravity will audit against these 6 gates**:
1. **Zero-Error Build**: `pnpm run check` and `pnpm run build` exit 0 with 0 TS errors and 0 Vite warnings.
2. **Aesthetic & Anti-Slop Pass**: Visual inspection of `1440×900` (Light & Dark) and `390×844` (Mobile) screenshots confirms Swiss technical restraint, crisp Inter/JetBrains Mono typography, tabular numbers, balanced whitespace, and zero purple gradients / emoji icons / overflow.
3. **Interactive Topology Alive**: Clicking nodes inspects real metadata; submitting any of the 3 presets visibly updates the topology, Privacy Firewall diff, and Inbox/Explore state.
4. **Real Synthesis Logic**: Submitting a novel custom intent with overlapping keywords pools correctly; submitting matching `offers`/`needs` creates an `emergent` goal; `private` intents never leak into external pools.
5. **Working Worker API**: `/api/health`, `/api/protocol`, `/api/sanitize`, `/api/synthesize` return valid JSON (and 400 on invalid payloads).
6. **Zero-Friction Cloudflare Readiness**: `wrangler.jsonc` remains clean and deployable directly on Cloudflare Workers without manual database setup.

---

## 9. Assumptions & Open Questions

- `[Assumption]` Default landing language is `ZH` with 1-click switch to `EN` (for global developer sharing on `agenet.si`), and default theme is `Light` (Architectural Paper) with 1-click `Dark` toggle.
- `[Assumption]` V1 persistence uses browser `localStorage` + stateless edge API (`/api/sanitize`, `/api/synthesize`); V1.5 will upgrade `/api/intents` and `/api/goals` to Cloudflare D1 + Vectorize for cross-user live sync.
- **Open for V1.5**: Should V1.5 authentication use GitHub OAuth (matching developer identity & `blog.agenet.si`) or ephemeral Ed25519 agent keypairs?
