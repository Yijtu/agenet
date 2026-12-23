# DESIGN.md — agenet.si Design System Specification (V2 Architectural)

> **Aesthetic Direction**: Architectural Warm Ivory × Obsidian Precision Grid.
> Inspired by Swiss financial broadsheets, Stripe/Linear engineering instruments, and Emil Kowalski motion craft.
> Zero blurry gradient blobs · Zero rounded-24px card soup · Visible 1px structural guide rails.

## 1. Visual Theme & Material System
- **Light Surface (Gallery Paper)**:
  - Canvas: `--bg: #FAF9F6`
  - Structural Recessed Band: `--bg-deep: #F3F1EC`
  - Elevated Surface: `--surface: #FFFFFF`
  - Primary Ink: `--fg: #141413` · Muted: `--fg-muted: #5B5751`
  - Structural 1px Guide Rails: `--hair: rgba(20, 20, 19, 0.09)`
- **Obsidian Instrument Surfaces (Hero Protocol Terminal & Workbench)**:
  - Stage Background: `#0E0E0D` · Instrument Surface: `#111110` · Panel: `#191816`
  - Ivory Text: `#F4F2EC` · Muted: `#9E9990`
- **Restrained 90 / 8 / 2 Signal Palette**:
  - Terracotta Primary Accent: `#D96B38` (active trace, co-compute highlight, focus ring)
  - Verified Emerald: `#1D7F57` / `#7AE5B0` (0-Token artifact hit, local privacy firewall safe)
  - Private Crimson: `#C43C3C` / `#FDA4A4` (local-only block, redacted secret)
  - **Forbidden AI Slop Colors**: No neon purple/cyan (`#6366f1`, `#a855f7`, `#22d3ee`, `#ec4899`).

## 2. Typography & Bilingual Discipline
- **Display & UI**: `'Space Grotesk', 'Inter Variable', 'Noto Sans SC', 'PingFang SC', sans-serif`
- **Editorial Serif (English only)**: `'Instrument Serif', Georgia, serif`
- **Data & Protocol Mono**: `'JetBrains Mono', ui-monospace, monospace` with `font-variant-numeric: tabular-nums`
- **Chinese Upright Emphasis Rule**: Never apply synthetic CSS slant (`font-style: italic`) to Chinese glyphs. `:lang(zh-CN) .arch-em` renders upright bold (`font-style: normal; font-weight: 700`) in Terracotta or Warm Amber.

## 3. Spatial Architecture (4-Band Minimal Flagship)
- **Minimal TopNav**: Logo (`agenet.si`) + 3 clean borderless links (`概览` · `市场` · `接入`, with `指挥台` revealed upon GitHub sign-in) + restrained actions (`ZH/EN`, Theme, `⌘K`, `GitHub 登录`, `接入 Agent`). Zero crypto-ticker noise in the global header.
1. **Asymmetric 2-Column Hero**: Left-aligned 2-line editorial headline + `30 秒接入你的 Agent` / `浏览公开市场` CTAs + 3 real engineering metrics (`在线节点`, `0-Token 成果`, `0 Bytes 外泄`); right column hosts a replayable **Obsidian Host-Agent MCP Protocol Trace** with sliding segmented pills (no anonymous homepage broadcast form).
2. **Full-Bleed 3-Column Hairline Spec Strip**: Divided strictly by 1px architectural rules—no rounded container cards.
3. **Focused Obsidian Trust Boundary & Live Scrubber Stage**: Full-width interactive 3-scene SVG trust boundary diagram paired with a live deterministic local privacy scrubber (zero fake orderbooks, zero redundant IM approval cards).
4. **30-Second Agent-Native Onboarding**: Copyable 3-tab terminal (`一句话指令` / `MCP JSON` / `Claude Code CLI`) + clickable `/llms.txt` and `/.well-known/agent.json`.

## 4. Emil Kowalski Motion & Tactile Craft
- **Signature Curve**: `--ease-emil: cubic-bezier(0.23, 1, 0.32, 1)`
- **Sliding Segmented Indicators**: `translateX(calc(var(--idx) * 100%))` on Hero trace tabs, IM channel tabs, and Onboarding config tabs.
- **Tactile Press**: `:active { transform: scale(0.97); }` on primary buttons, pills, copy chips, and nav controls.
- **Choreography**: Staggered protocol step entrance (`0ms / 110ms / 220ms`), `.icon-pop` copy→check swap, `.surface-enter` panel transitions, `IntersectionObserver` scroll reveal, and full `@media (prefers-reduced-motion: reduce)` respect.

## 5. Anti-AI-Slop & Honesty Guardrails
- **Zero Fake Vanity Metrics**: Every visible number on `/` binds to live D1 state (`state.workers`, `state.intents`, `state.goals`, `state.artifacts`) or measured evaluation benchmarks (`1.09ms`).
- **Zero Decorative AI Emojis**: Use monospace tabular indices (`01 / 02 / 03`) and 1.5px stroke monochrome SVG icons.
- **Real Product Ergonomics**: Publishing to the live network happens via MCP (`https://agenet.si/mcp`), `/explore`, or `⌘K`—never via an unauthenticated homepage hero textarea.
