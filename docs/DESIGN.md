# Design system

Written as a task brief (Goal / Where / Constraints / Verify), the pattern the
Prompting Master Brain playbooks recommend for handing UI work to an AI agent.

**Goal.** A calm, professional sports-app look: dark surfaces, one brand green,
clear numbers, consistent line icons. Coaching status colours stay meaningful
(green good, amber watch, red fix, blue info).

**Where.**
- Tokens and components: `css/style.css` (`:root` tokens at the top; the
  "Modern app layer" at the bottom refines older component rules, so keep it last).
- Icons: `js/icons.js` (`icon(name)`, Lucide-style strokes; `brandMark()` for the top bar).
- Font: Inter variable, self-hosted in `vendor/inter/` (works offline, no CDN).
- App icon: `icons/icon.svg`; PNGs are rendered from it.

**Constraints.**
- Phone first: tap targets 44px or more, floating tab bar above the home indicator.
- Desktop (1000px and wider): tabs become a left rail, content up to 880px,
  library tiles sit beside the progress chart, swing and round lists go two-up.
- No build step, no external requests; bump `VERSION` in `sw.js` on every release.
- Prefer icons over emoji in chrome (top bar, nav, primary buttons).

**Verify.** Screenshot Swings, a swing report, New swing, Play, Scores, a round
and Settings at 390x844 and 1280x860, and check nothing overflows.
