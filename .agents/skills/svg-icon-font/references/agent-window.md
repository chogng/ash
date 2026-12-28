# Agent Window icons

## Design language

Agent Window icons should feel familiar, precise, and quiet. A distinctive silhouette helps people find a command at a glance. A light, open outline keeps the emphasis on the words beside it.

Use the six Library menu icons below as the visual reference for new and revised monochrome icons.

### Choose one idea for each action

Start with what people expect to happen. Pick the object, gesture, or relationship that best distinguishes the action from its neighbors. Leave the finer details to the label.

![Overlapping pages](../../../../resources/icons/agent-window/copy-large.svg) **Duplicate** and ![Interlocking links](../../../../resources/icons/agent-window/link.svg) **Copy link** both involve copying. The icons show what each action gives someone. Two overlapping pages suggest a second item, while a chain suggests a connection to the original.

### Give simple shapes a human quality

Start with simple geometry. Let the way people hold, use, or move an object give it character. Soften the outline where it feels natural and keep a crisp point where it carries meaning.

![Pushpin](../../../../resources/icons/agent-window/pin.svg) **Pin to sidebar** and ![Pencil](../../../../resources/icons/agent-window/edit.svg) **Rename** show familiar tools tilted as if ready to use. The shared tilt makes them feel related. The pin’s broad head and the pencil’s long body make them easy to tell apart.

### Balance the family by eye

Give actions of equal importance equal visual weight. Leave enough open space for each silhouette to read clearly beside text. A symbol that consistently draws the eye first can suggest an unintended priority.

![Two people](../../../../resources/icons/agent-window/collab.svg) **Share** gives two people room to stand side by side. ![Turning arrow](../../../../resources/icons/agent-window/move-to.svg) **Move to** conveys motion in a single, narrower gesture. Their different proportions help them feel equally prominent in the same menu.

## Drawing

- Use a 20px canvas for standard icons. Dedicated drawings may use an 8, 12, 16, 32 or 40px square viewBox. Draw directly at the intended size with origin (0, 0) and no transforms.
- Use a uniform stroke with round caps and joins. Standard artwork uses `stroke-width="1.25"`. Keep corners small enough to preserve the straight sides of a box.
- Measure the visible outline including the stroke. Most icons span 14–16px. Simple marks such as Add and Close typically span 12–14px.
- Follow the [artwork naming rule](../SKILL.md#图稿). For example, `slides-40.svg` generates `Lxicon.slides40` for a creation card. Its toolbar uses `Lxicon.slidesLarge`. A dedicated drawing retains its own proportions and stroke at regular weight.

## Chevron artwork

Choose the [size token for the control's role](../../../../.github/instructions/design-tokens.instructions.md#lxicon-size--icon-font-size) and the corresponding named glyph. CSS controls the rendered size. Changing it keeps the selected SVG. The same naming pattern applies to all four directions.

| Size | Right arrow | Regular stroke |
| --- | --- | --- |
| 8px | `Lxicon.chevronRightMicro` | 1px |
| 12px | `Lxicon.chevronRightCompact` | 1.25px |
| 16px | `Lxicon.chevronRight` | 1.25px |
| 20px | `Lxicon.chevronRightLarge` | 1.25px |

## Font configuration

`Ash UI Variable` (`lxicon-variable.woff2`) supports `wght` from 400 to 700 and defaults to 400. Set the weight with `--ash-icon-font-weight`. Hover and selection preserve stroke weight. Selection may use a filled variant.

Standard glyphs interpolate automatically. Register only dedicated centerline masters in `resources/icons/agent-window/variable/sidebar/manifest.yaml`.

Use [sessions.json](../../../../resources/icons/font/sessions.json) for the following overrides.

| Purpose | Configuration |
| --- | --- |
| Preserve brand artwork | List brand IDs in `fixedBrands`. |
| Adjust stroke width by optical size | Under `opticalSizes`, `strokeWidth` defaults to 1.25 CSS px. The 24px size uses 1.5 CSS px. |
| Substitute artwork at a given size | Use `centerlines` for redrawn strokes and `filledPaths` for solid contours and cutouts. |
| Share a 16px SVG with the IDE | List its ID in `opticalSizes.16.shared` to use `resources/icons/ide/<id>.svg`. Provide the matching 20px master. |
| Handle strokes drawn as filled paths | Identify paths in `outlinedFills` and record their original stroke widths in `sourceWidths`. |
| Correct inset strokes inside masks | `insetStrokes` |
| Convert solid shapes to outlines | `outlineShapes` |
| Remove redundant details | `omitShapes` |

Shape indices start at zero and exclude the contents of `defs`, `mask`, and `clipPath`. Remove stale indices when replacing artwork.

## Review

- Read the actions together at 100% and 125% zoom. Can people distinguish neighboring commands quickly? Does any icon draw more attention than its action deserves?
- Check spacing, optical alignment, and apparent stroke weight. Correct an outlier within its artwork before changing the control or the icon column.
- Check weights 400, 500, 600, and 700. Standard glyphs should grow progressively heavier while keeping their advance and baseline stable. Keep contours inside the canvas and openings clear. Brand glyphs must match their source and render identically at every weight.
