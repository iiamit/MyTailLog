# Bundled fonts

Unmodified variable TrueType fonts from [google/fonts](https://github.com/google/fonts/tree/e44c4b011a820c2cbe2fd2cfa8052037d7edb571/ofl), pinned to commit `e44c4b011a820c2cbe2fd2cfa8052037d7edb571`:

- `SpaceGrotesk.ttf`: `spacegrotesk/SpaceGrotesk[wght].ttf` (weight 300–700).
- `InstrumentSans.ttf`: `instrumentsans/InstrumentSans[wdth,wght].ttf` (weight 400–700; default width).
- `JetBrainsMono.ttf`: `jetbrainsmono/JetBrainsMono[wght].ttf` (weight 100–800).

Each font's SIL Open Font License and copyright notice are included alongside it.
The complete upstream fonts retain their character coverage. `next/font/local`
emits and preloads them from our own origin; no font service is contacted during
builds. Keep the existing CSS variables and `display: swap` when updating them.

Direction D (redesign, `ui_v2`) adds, from `google/fonts` `main` on 2026-11-18:

- `LibreFranklin.ttf`: `librefranklin/LibreFranklin[wght].ttf` (weight 100–900). The app voice.
- `Literata.ttf`: `literata/Literata[opsz,wght].ttf` (weight 200–900, optical size 7–72). Transcribed text only.

The pages load WOFF2 cuts with a Latin subset, made from those TTFs with fontTools 4.55 (`pip install fonttools brotli`):

```
U="U+0000-00FF,U+0131,U+0152-0153,U+02BB-02BC,U+02C6,U+02DA,U+02DC,U+0304,U+0308,U+0329,U+0394,U+2000-206F,U+20AC,U+2122,U+2190-21FF,U+2200-22FF,U+2318,U+25A0-25FF,U+2713,U+2715,U+FEFF,U+FFFD"
fonttools subset LibreFranklin.ttf --unicodes="$U" --layout-features='*' --flavor=woff2 --output-file=LibreFranklin-latin.woff2
fonttools varLib.instancer Literata.ttf opsz=16 -o /tmp/Literata-wght.ttf
fonttools subset /tmp/Literata-wght.ttf --unicodes="$U" --layout-features='*' --flavor=woff2 --output-file=Literata-latin.woff2
```

- `LibreFranklin-latin.woff2` keeps the weight axis (100–900).
- `Literata-latin.woff2` keeps the weight axis and pins optical size at 16: Literata only sets transcribed text at 15–17px (`--type-paper-size`, `--type-paper-small-size`), so the opsz axis was not doing any work.
- The range is the Google Fonts "latin" set plus the arrows, maths signs, shapes and check marks the UI copy uses.

On a v2 page this is 30,844 B + 80,292 B = 111,136 B, down from 1,142,568 B for the two TTFs (`test/fonts-v2.test.ts` holds the budget).
They load through `next/font/local` (`src/app/fontsV2.ts`) as `--font-libre-franklin` and `--font-literata`, which `src/ui/tokens.css` reads.
Only Libre Franklin is preloaded. The TTFs stay here as the sources for these cuts and for the PDF instances in `src/lib/pdf/fonts`.
