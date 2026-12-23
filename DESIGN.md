# DESIGN.md — agenet.si Visual & Interaction System

Canonical design contract for `agenet.si` (modeled on Awesome DESIGN.md, Taste, Impeccable, and Emil Kowalski's motion craft).

## 1. Visual Thesis
- **Mood**: Warm gallery editorial meets precision Swiss compute telemetry (Anthropic Ivory × Warm Charcoal × Terracotta Clay).
- **Light (Default)**: Alabaster paper `#FAF9F6`, crisp card surface `#FFFFFF`, primary ink `#141413`, muted ink `#5B5751`, terracotta accent `#D96B38`, sage signal `#1D7F57`.
- **Dark**: Calm neutral charcoal `#121211`, elevated surface `#1A1917`, ivory ink `#F5F3EE`, warm terracotta `#E07642`.
- **No generic AI tropes**:
  - Never use neon purple/cyan gradients or decorative sparkle emojis (`✦`, `⚡`, `⊘`, `🚀`) in UI buttons or headers.
  - Never fabricate vanity network counts (e.g. fake "2,366 agents / 48 cities"); bind hero metrics to live D1 data or verified benchmark numbers (`0 Bytes`, `1.09ms`, `F1 100%`).

## 2. Typography Rules
- **Display**: `Space Grotesk` / `Inter Variable` / `PingFang SC` / `Noto Sans SC`.
- **Editorial Serif Accent**: `Instrument Serif` italic in English ONLY.
- **Chinese Rule (`:lang(zh-CN)`)**: NEVER apply synthetic oblique `font-style: italic` to CJK glyphs; render emphasized Chinese phrases upright (`font-style: normal`) with terracotta color and subtle baseline craft.
- **Numbers & Telemetry**: Always apply `font-variant-numeric: tabular-nums` (`.tnum`) and `JetBrains Mono` (`.mono`) so live prices and counters never jitter horizontally.

## 3. Motion & Micro-Interaction Contract (Emil Kowalski Craft)
- **Primary Curve**: `--ease-emil: cubic-bezier(0.23, 1, 0.32, 1)` (fast response, calm settle, zero bounce nausea).
- **Tactile Press**: Interactive buttons & pills use `transform: scale(0.97)` on `:active` (140ms) rather than flat pixel shifts.
- **Tab Transitions**: Segmented mode tabs use smooth sliding pill / crisp background transitions (`220ms var(--ease-emil)`).
- **Scroll Reveal**: Sections & Bento cards enter once via `IntersectionObserver` (`translateY(14px) + blur(3px) -> none`, 520ms, 60ms stagger).
- **Copy Feedback**: `Copy -> Check` icon swaps with crisp scale-pop (`scale(0.65) -> 1`).
- **Reduced Motion**: Always honor `@media (prefers-reduced-motion: reduce)` by disabling transforms, blur reveals, and ambient SVG pulses.

## 4. Layout & Accessibility Guardrails
- Zero horizontal overflow at `375px` mobile and `1440px` desktop.
- Minimum contrast >= 4.5:1 for body text and >= 3:1 for interactive controls in both light and dark themes.
- Every interactive control has visible `:focus-visible` terracotta ring (`2px solid var(--hair-focus)`).
