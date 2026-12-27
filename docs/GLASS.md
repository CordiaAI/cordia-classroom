# GLASS.md — Cordia's one glass design system

Owner: Jude. Status: approved direction, 2026-12-11. Every screen follows this. Nothing ships that doesn't.

Builders: load the `liquid-glass` skill (Cordia's glass system) before touching UI, and run the website finish gate (charles-unslop → charles-polish → charles-ux-animation) before calling any screen done.

---

## 1. The rules (short version)

1. **Every interactive control is liquid glass.** Buttons, icon buttons, tabs, segmented controls, dropdowns, chips, menu items, tiles, cards. No flat grey, no flat white, no solid color blocks.
2. **Color only ever appears as tint.** Anything with color (classes, accent, states) is *tinted glass* — sea glass: translucent, the color glowing through, never a painted block.
3. **No white borders. Anywhere.** Edges come from light (an inner top highlight and a soft shadow), never from a stroked outline.
4. **Glyphs sit slightly above their surface.** Icons, text and drawings on a control get a subtle lift, so they read as raised a hair above the glass.
5. **Same role = same size, same shape.** Two buttons that do the same kind of job look identical: same height, same corner radius, same padding, same type.
6. **One of each component.** One button, one segmented control, one dropdown, one menu, one card, one tile. Screens use them; they never restyle them.

## 2. References Jude picked

- **Button target:** the floating **Tutor** pill (bottom right on every page). Every button should have that glass.
- **Segmented depth target:** the Library toggles (Mine / Saved / Classrooms / Class sets, and All / Guides / Learn…). The track is recessed, and the selected pill sits raised. Keep that depth; make the selected thumb **glass** instead of flat white.
- **Tile direction:** the **New** dialog (Upload / Paste / Link / Record). Close to right, but its tiles are squarer than everything else, so they get the shared tile radius.
- **Hated:** the white border and white lower half on class cards.

## 3. Material

All values are starting points; tune them against the clouds background and the paper background in light and dark mode.

| Token | Light | Dark |
|---|---|---|
| `--glass-fill` | `rgba(255,255,255,0.18)` | `rgba(22,22,26,0.30)` |
| `--glass-blur` | `blur(20px) saturate(160%)` | `blur(22px) saturate(150%)` |
| `--glass-highlight` (inset, top edge) | `inset 0 1px 0 rgba(255,255,255,0.55)` | `inset 0 1px 0 rgba(255,255,255,0.14)` |
| `--glass-inner-glow` | `inset 0 0 0 0.5px rgba(255,255,255,0.10)` | `inset 0 0 0 0.5px rgba(255,255,255,0.06)` |
| `--glass-shadow` | `0 1px 2px rgba(0,0,0,0.06), 0 8px 24px rgba(0,0,0,0.08)` | `0 1px 2px rgba(0,0,0,0.30), 0 10px 28px rgba(0,0,0,0.35)` |

- **No `border`** on any glass element. The inner glow is the only edge, and it's an inset shadow, not a border.
- **Tint (sea glass):** mix the tint color into the fill at 14–22% and into a soft inner gradient (top lighter, bottom deeper). Class colors, the accent, success and error all use the same tint recipe at different hues.
- **Dark mode is Lamplit charcoal** (Jude, 2026-12-17): neutral charcoal (#131314) with two soft pools of grey light behind the panes, and no photo. Panes are charcoal glass (rgba(40,40,42,.52)), menus #2A2A2C, text #F0F0EE. No colour cast anywhere. Colour in dark comes only from what the person picked: their accent (on accent elements only) or a coloured background (Dusk, Meadow).
- **Your own photo:** the frost behind words and cards follows the photo (`web/lib/photoFrost.mjs`): it is measured once on the device, finely and with no blur (many panes have none of their own), a busy photo keeps the full strength and a calm one shows through. No measurement means the full strength. With reduced transparency or no backdrop blur, these panes are solid. Large headings need 3:1, so over a calm photo they sit bare or on a soft halo.
- **Fallbacks:** with `prefers-reduced-transparency` or no `backdrop-filter`, use a solid surface at the same tint, keeping contrast. With `prefers-reduced-motion`, no shimmer or lift animation.

## 4. Glyph lift (the 3D look)

Applies to every icon, label and drawing inside a control.

- **Text:** `text-shadow: 0 1px 0 rgba(255,255,255,0.45), 0 1px 2px rgba(0,0,0,0.12)` (light). Dark mode: `0 1px 0 rgba(255,255,255,0.08), 0 1px 2px rgba(0,0,0,0.45)`.
- **Icons:** the same as `filter: drop-shadow(...)`, with the stroke slightly heavier than the body text weight.
- **Pressed:** the glyph sinks (shadow shrinks to `0 0.5px 1px`), and the control scales to 0.98 with a soft inset shadow. 120 ms in, 160 ms out.
- **Subtle, never embossed.** It should read as "a hair above the glass", not keycaps.

## 5. Geometry

| Role | Height | Radius | Padding | Type |
|---|---|---|---|---|
| Small control (chips, filters, segmented items) | 32 | full pill | 12 / 14 | 14 medium |
| Standard button, dropdown trigger, tab | 40 | full pill | 16 / 18 | 15 medium |
| Large button (primary actions in headers) | 48 | full pill | 20 / 22 | 16 semibold |
| Icon button | 32 / 40 / 48 circle | full | — | 18 / 20 / 22 icon |
| Tile (New dialog, quick actions) | ≥ 96 | 20 | 16 | 15 medium |
| Card (class, guide, set) | auto | 24 | 16–20 | — |
| Panel, menu, dialog | auto | 24 | 8–24 | — |

**A rule a test enforces:** no hand-written height, radius or padding on a control outside these components.

## 6. Components

1. **GlassButton:** clear glass. Variants: `default`, `primary` (accent-tinted glass, the main action on a screen, at most one per view), `quiet` (for toolbar density, same glass and less shadow), `danger` (red-tinted glass). "Study now" and "+ New" become `primary`.
2. **GlassIconButton:** a circle. The star, ⋯, close X, arrows, mic and attach buttons all use it. (This also delivers feedback item FB2-3, glass circles on X and arrows.)
3. **GlassSegmented:** a recessed track with a raised **glass** thumb that glides between items, stretching as it goes and settling into place (about 260 ms; a drag past the end gives a little, like elastic; the keyboard moves it at once). Used for Mine/Saved…, All/Guides…, and the list/grid view toggle.
4. **GlassSelect:** **one** dropdown for the whole app: a glass pill trigger with a chevron, opening a GlassMenu. The composer's class picker ("All classes ▾"), the drawer's guide picker, sort and filters all use it. Fixes "the right picker doesn't look like the left dropdown."
5. **GlassMenu:** one glass panel holding rows, drawn once in `web/styles/glass-menus.css` for every menu, popover, dropdown list and suggestion list (the sidebar's glass: `--glass-fill` over `--glass-blur` via `--menu-frost`, so it takes the colour behind it, radius 20, rows 44px with radius 12; Solid and reduced transparency keep the solid fill; `web/tests/floating-glass.test.mjs` fails on a white or card fill on any floating surface); rows highlight with a tint on hover. A menu grows out of the button that opened it and goes back into it (`web/styles/controls-motion.css`, `web/lib/growFrom.js`); opened from the keyboard it is just there. More tools uses it. **The account menu is the exception (Jude, 2026-12-16): its items are see-through glass pills**, never white ones.
6. **GlassChip:** a 32-high pill for filters and tool shortcuts.
7. **GlassTabs:** the guide's Outline / Learn / Flashcards / Practice. Unselected tabs are glass; the selected one is a raised glass thumb, the same depth as GlassSegmented.
8. **GlassCard and ClassCard:** a ClassCard is **one tinted sea-glass surface in the class color, edge to edge**. No white lower half and no border. The raised class icon sits in a slightly deeper tinted glass disc; the course code and name sit on the same glass with glyph lift; the "N items" count is a GlassChip; ⋯ is a GlassIconButton.
9. **GlassTile:** the New dialog's Upload / Paste / Link / Record and "Or make a new" items: one tile radius (20) and one height, so the big tiles and the small row match the family.
10. **Composer:** a glass panel. The input area is a recessed glass well, not a white box inside a box. Attach and mic are GlassIconButtons, and the class picker is a GlassSelect.

### 6a. Buttons as built (GL-BTN, 2026-12-16)

`web/styles/glass-buttons.css`, loaded after `glass.css`, is the one place a button's glass is drawn. Values live in `tokens.css`.

- **Default glass** (secondary buttons, chips, both dropdowns, icon buttons): `--glass-sheen` over `--glass-control`, no border, `--gl-btn-shadow` (inner top highlight, hairline, soft drop). Hover: `--gl-btn-shadow-hover`. Follows the Glass slider, Solid and reduced transparency through the tokens.
- **Primary** (New chat, Done, Study now, + New): sea glass, chosen by Jude 2026-12-16. The accent is tinted into the control glass, 14% at the top to 24% at the bottom (16–26% in dark), with the ink label; pressed deepens 10 points. A light custom accent tints with the colour picked, not its darkened fill. Black reads as smoky glass, white as clear glass.
- **Selected glass** (current sidebar item, pressed chip): the accent at 5% over light glass, so a dark accent never reads as a dark block.
- **Danger** is red glass, and stays red at Solid and under a look.
- **Icon buttons** are glass circles at all times.
- **Account menu pills and the Make it yours sheet** (finish gate, 2026-12-18): the pills wear this button glass with no stroked rim; the sheet takes the form dialogs' dense frost (the menu fill at 92%) with no white rim.
- **Glyph lift:** `--glyph-lift` (text) and `--glyph-lift-icon` (icons) per section 4; the white label on red glass lifts in shade; pressed, `--glyph-sink`.
- **Segmented thumb:** default glass, raised on the sunken track (not at Solid).
- **One dropdown:** the native select and the Tutor picker are both a 40px glass pill with the chevron 14px in.
- **Focus (FB2-4):** no ring on a pointer press. A focused field's own edge takes the focus colour with a soft `--focus-glow`, instead of a second ring around it. Keyboard focus on buttons keeps the solid ring (contrast).

## 7. Layout changes in the same pass

- **Sidebar:** every class is visible with its class icon (a small tinted glass disc). Remove "See all" and the "+" add-class button from the sidebar (adding a class stays in the Library, plus a row in "+ New"). Recent chats move below the classes and scroll if needed. This is FB2-2 + V7.
- **Sidebar over the student's own photo:** at every Glass level but Solid it keeps a floor of its own tint (62% light, 77% dark), and at Clear a 10px frost; both thin to what the measured photo needs (those are the ceiling), so every word and icon is 4.5:1 or better while the photo still comes through (`web/styles/glass-menus.css`, measured by `tests/qa/sidebar-contrast-check.cjs`).
- **The Tutor drawer goes away** (ASK-CORDIA AC1–AC3). Chats live on the chat home. On any other page, the floating Tutor glass pill, or ⌘/, summons the cursor with a small glass prompt. The drawer's chips (Explain / Make guide / Practice / Flashcards / Edit outline) become suggestions in that prompt.
- **No focus/click ring** that looks like a border on click (FB2-4). Keyboard focus shows as a soft accent glow, not a white stroke.
- **No underlines, ever.** Nothing shows a hyperlink-style underline, on hover, focus or anywhere else (Jude, 2026-12-16). The G1 guardrail checks for it.
- **Only clickable things look raised.** A surface that can't be clicked (an info tile) gets a hair less shadow than a control (Jude, 2026-12-16).

## 8. Build order

1. **G0: components.** Build all ten components in §6 with stories: every variant and state (default, hover, pressed, focus, disabled, selected), in light and dark, on the clouds and paper backgrounds. Revive and fold in V5 (#303) here.
2. **G1: guardrail.** A lint rule or test that fails on: a `border` on any glass element, a raw `<button>`/`<select>` outside the components, and hand-set heights, radii or padding on controls.
3. **G2: sidebar** (§7) and **ClassCard**.
4. **G3: sweep** every screen to the components: home and chat, Library, class page, guide (tabs, Outline, Learn, Flashcards, Practice, Quiz), the New dialog, menus, settings, the composer. One PR per area.
5. **G4: Tutor drawer removal** with AC1–AC3.
6. **G5: proof.** A contact sheet of every screen at 1440 and 768, light and dark, before and after, plus the finish gate on each.

## 9. Acceptance

- Zero `border` declarations on glass surfaces (the G1 test).
- Every control on every screen comes from §6 (the G1 test).
- Contrast: text on glass ≥ 4.5:1 over the worst patch of each background (measured, not eyeballed).
- Jude signs off on the G0 stories before the G3 sweep starts.
