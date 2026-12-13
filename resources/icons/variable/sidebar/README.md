# Sidebar variable icon experiment

Four existing monochrome sidebar icons, with a `wght` axis from 400 to 700.
At 16px, the designed stroke ranges from 1px to 1.5px. Weight 550 gives 1.25px.
There is no optical-size or animation axis in this experiment.

The source centerlines come from `resources/icons/18/{add,code,projects,clockface}.svg`.
The plus's two round-capped centerlines reproduce its existing filled silhouette.
The other strokes are expanded at matching fixed sample positions. The generated
regular/bold SVG masters retain the 16×16 cell and corresponding contour points.
Regular/bold masters are generated intermediates under `.build/`, not a second
set of artwork the user must supply. The original SVGs remain the editable sources.

Follow `.agents/skills/svg-icon-font/SKILL.md` for SVG imports and font generation.
Install its `requirements.txt`, then run:

```sh
python3 .agents/skills/svg-icon-font/scripts/build_sidebar_variable.py
python3 -m http.server 8765 --bind 127.0.0.1 --directory .build/variable-sidebar-icons
```

Open `http://127.0.0.1:8765` for a preview using the actual WOFF2 file. The build
checks master compatibility, compiles the font, validates glyph mappings and
variation data, and renders five intermediate instances. The preview compares
the original SVGs against real variable-font glyphs at matching sizes.

The [Agent Window icon rules](../../../../src/ash/sessions/STYLE.md#图标与点击区域)
specify the weight used for these four glyphs. Selected controls can use a
filled glyph such as `projects-filled`. The IDE keeps the original outlines at weight 400.

To update the shipped static and variable fonts and their shared registry map, run:

```sh
python3 .agents/skills/svg-icon-font/scripts/build_product_font.py
```

The shipped files live beside the shared renderer in
`src/ash/base/browser/ui/lxicons/`. `lxicon.woff2` preserves IDE artwork.
`lxicon-variable.woff2` combines these four variable glyphs with the fixed outlines
from `resources/icons/18/` and the optical settings in `resources/icons/font/sessions.json`. For each registered optical size the
product builder scales both weight masters by the inverse size ratio. This keeps
the stroke at weight 550 aligned with the fixed outlines at every size. The
standalone sidebar preview uses only the 16px masters.
