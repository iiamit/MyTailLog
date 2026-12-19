---
name: MyTailLog
description: Aircraft logbook index and maintenance tracker, drawn as a tabbed records binder with a line map of the aircraft's life.
colors:
  cover: "#17191e"
  cover-2: "#24272e"
  on-cover: "#f2f1ec"
  on-cover-2: "#a9adb6"
  mat: "#2a2c31"
  leaf: "#ffffff"
  leaf-2: "#f4f4f1"
  ink: "#15171b"
  ink-2: "#454a52"
  ink-3: "#636973"
  rule: "#d9dad5"
  rule-2: "#b8bab4"
  control-border: "#7d828a"
  alarm: "#dd3418"
  alarm-text: "#c42e15"
  alarm-bg: "#fde9e4"
  on-alarm-bg: "#7a1707"
  section-status: "#2a3dbe"
  section-books: "#edbb1b"
  section-books-ink: "#7a5c00"
  on-section-books: "#1c1600"
  section-maint: "#0b6b6a"
  section-maint-ink: "#0b6665"
  section-aircraft: "#2f7533"
  section-aircraft-ink: "#2c6e30"
  section-docs: "#85491f"
  section-docs-ink: "#824a22"
  section-share: "#6b44b8"
  section-share-ink: "#5a36a3"
  section-setup: "#3a3f46"
  line-airframe: "#23318f"
  line-engine: "#a8326b"
  line-propeller: "#4a4f57"
  line-avionics: "#0f7fa6"
  line-other: "#6b7078"
  highlight: "rgba(255,214,10,0.42)"
  highlight-edge: "#c99700"
typography:
  board-title:
    fontFamily: "Libre Franklin, system-ui, sans-serif"
    fontSize: "30px"
    fontWeight: 800
    lineHeight: 1.1
    letterSpacing: "-0.01em"
  lede:
    fontFamily: "Libre Franklin, system-ui, sans-serif"
    fontSize: "22px"
    fontWeight: 400
    lineHeight: 1.35
  heading:
    fontFamily: "Libre Franklin, system-ui, sans-serif"
    fontSize: "20px"
    fontWeight: 800
    lineHeight: 1.25
  section:
    fontFamily: "Libre Franklin, system-ui, sans-serif"
    fontSize: "16px"
    fontWeight: 700
    lineHeight: 1.5
  body:
    fontFamily: "Libre Franklin, system-ui, sans-serif"
    fontSize: "16px"
    fontWeight: 400
    lineHeight: 1.6
  body-strong:
    fontFamily: "Libre Franklin, system-ui, sans-serif"
    fontSize: "16px"
    fontWeight: 700
    lineHeight: 1.4
  small:
    fontFamily: "Libre Franklin, system-ui, sans-serif"
    fontSize: "14px"
    fontWeight: 400
    lineHeight: 1.45
  caption:
    fontFamily: "Libre Franklin, system-ui, sans-serif"
    fontSize: "13px"
    fontWeight: 600
    lineHeight: 1.4
  label:
    fontFamily: "Libre Franklin, system-ui, sans-serif"
    fontSize: "13px"
    fontWeight: 700
    lineHeight: 1.2
  button:
    fontFamily: "Libre Franklin, system-ui, sans-serif"
    fontSize: "15px"
    fontWeight: 700
    lineHeight: 1
  paper:
    fontFamily: "Literata, Georgia, serif"
    fontSize: "17px"
    fontWeight: 400
    lineHeight: 1.6
  paper-small:
    fontFamily: "Literata, Georgia, serif"
    fontSize: "15px"
    fontWeight: 400
    lineHeight: 1.5
rounded:
  s: "3px"
  m: "4px"
  l: "5px"
  round: "50%"
  pill: "999px"
spacing:
  "1": "4px"
  "2": "8px"
  "3": "12px"
  "4": "16px"
  "5": "20px"
  "6": "24px"
  "7": "28px"
  "8": "32px"
components:
  button-primary:
    backgroundColor: "{colors.ink}"
    textColor: "{colors.leaf}"
    rounded: "{rounded.m}"
    padding: "0 18px"
    height: "42px"
    typography: "{typography.button}"
  button-secondary:
    backgroundColor: "{colors.leaf}"
    textColor: "{colors.ink}"
    rounded: "{rounded.m}"
    padding: "0 18px"
    height: "42px"
  button-on-board:
    backgroundColor: "{colors.leaf}"
    textColor: "{colors.ink}"
    rounded: "{rounded.m}"
    padding: "0 12px"
    height: "34px"
  button-alarm:
    backgroundColor: "{colors.leaf}"
    textColor: "{colors.alarm}"
    rounded: "{rounded.m}"
    padding: "0 18px"
    height: "42px"
  input:
    backgroundColor: "{colors.leaf}"
    textColor: "{colors.ink}"
    rounded: "{rounded.m}"
    padding: "0 12px"
    height: "44px"
  leaf:
    backgroundColor: "{colors.leaf}"
    textColor: "{colors.ink}"
    rounded: "{rounded.s}"
    padding: "26px 30px 28px"
  rail:
    backgroundColor: "{colors.cover}"
    textColor: "{colors.on-cover}"
    width: "216px"
  section-tab:
    backgroundColor: "{colors.section-status}"
    textColor: "{colors.leaf}"
    rounded: "{rounded.l}"
    height: "50px"
---

# Design System: MyTailLog

<!-- impeccable:design-map -->
Name: MyTailLog
Colors: primary: ink #15171b; secondary: section-status #2a3dbe; tertiary: line-airframe #23318f; neutral: cover #17191e; primary: alarm #dd3418; primary: alarm-text #c42e15; primary: alarm-bg #fde9e4 (+30 more in the sidecar)
Fonts: Libre Franklin (board-title, lede, heading, section, body, body-strong, small, caption, label, button); Literata (paper, paper-small)
Type sizes: board-title 30px, lede 22px, heading 20px, section 16px, body 16px, body-strong 16px, small 14px, caption 13px, label 13px, button 15px, paper 17px, paper-small 15px
Spacing: 1 4px, 2 8px, 3 12px, 4 16px, 5 20px, 6 24px, 7 28px, 8 32px
Radius: s 3px, m 4px, l 5px, round 50%, pill 999px
North Star: "The Tabbed Binder"
Rules:
- The Ink and Vermilion Rule. Status is ink plus one alarm colour: a filled ink dot is current, a vermilion ring is due soon, a solid vermilion slip is overdue, a dashed ring is no record.
- The Board Rule. Section hues fill boards and tabs.
- The Line Ink Rule. Logbook inks belong to the map and its keys.
- The Two Voices Rule. If the software wrote it, it is Libre Franklin.
- The Paper Stack Rule. A leaf lies on the board; it does not float.
Elevation:
- Leaf edge: 0 1px 0 rgba(0,0,0,.25)
- Add button: 0 8px 18px -8px rgba(0,0,0,.7)
Don't:
- Don't use green or amber anywhere, or vermilion for anything but overdue, due soon, errors and destructive confirmation.
- Don't put a raw section hue on a leaf, or draw the map on a board.
- Don't set software-written text in Literata or transcribed text in Libre Franklin.
- Don't use a monospace face (except for literal code on the API docs and help, see Typography), a third typeface, emoji or Unicode glyphs as icons (icons are Lucide).
- Don't add card shadows, glows or gradients.
- Don't let an AI reading the owner hasn't confirmed change any status, Verdict, map ring, share or export.
- Don't write "airworthy", "legal to fly", "grounded" or "compliant" as a conclusion.
Do:
- Do generate colours, type and spacing from `tokens.json`; no literal values in components.
- Do show every status as a mark plus a word, using ink and vermilion only.
- Do put the source page one step away from every fact: on the right leaf (web, tablet) or one tap away (phone).
- Do keep one primary (ink-filled) button per view.
- Do set every number with tabular figures in Libre Franklin.
- (+2 more)
Components (15): Buttons, Chips, Navigation, StatusMark (signature), TrustMark (signature), Verdict (signature), PageCite (signature), Primary Button, Secondary Button, Alarm Button, Text Input, Section Tab, Status Marks, Leaf with Verdict, Trust Marks
Map: docs/redesign/handoff/
Map: apps/web/src/ui/tokens.css
Full: .impeccable/design-full.md (read a section when you need its detail)
