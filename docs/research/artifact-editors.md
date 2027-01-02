# Artifact editor research

These notes preserve the sources and limits of earlier reviews. The [workspace proposal](../design/artifact-workspaces.md) describes the intended experience. The [artifact guide](../../src/ash/sessions/contrib/artifact/README.md) tracks current behavior in Ash.

## Workspace comparison, 2026-10-06

The review used public product pages and help articles. It did not cover signed-in workflows. The beta labels below describe the review date only.

| Reference                                                                                           | Observation at the time                                                                                                                                                                                                                                                        | Implication for Ash                                                                        |
| --------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------ |
| [Figma Design](https://www.figma.com/design/) and [prototyping](https://www.figma.com/prototyping/) | Interface design, component reuse and interaction testing shared a surface. The [design agent](https://help.figma.com/hc/en-us/articles/37998629035799-Work-with-the-Figma-agent-in-design-files) was in public beta and supported selection context and ongoing conversation. | Keep precise edits and prototype playback in Design. Show the selection carried into chat. |
| [FigJam](https://www.figma.com/figjam/)                                                             | The board supported diagrams, notes and group planning. The [beta overview](https://help.figma.com/hc/en-us/articles/4406787442711-What-Figma-features-are-in-beta) listed the FigJam and Slides agents in closed beta.                                                        | Whiteboard needs spatial organization, connections and a clear scope for requests.         |
| [Figma Slides](https://www.figma.com/slides/)                                                       | A deck organized work around an ordered presentation.                                                                                                                                                                                                                          | Distinguish editing a slide, discussing an outline and presenting the deck.                |

## Drawing, animation and media, 2026-10-02

The earlier comparison used public product material. The October 6 review above supersedes its workspace and beta descriptions.

- [Figma file types and Drafts](https://help.figma.com/hc/en-us/articles/360038511153-Create-a-new-file) distinguished creation tools from storage locations. [The Slides interface](https://help.figma.com/hc/en-us/articles/24170630629911-Explore-Figma-Slides) showed how to keep a simple default view with deeper controls available on demand.
- The review associated Figma Draw with precise vector editing. [Figma Make editing](https://help.figma.com/hc/en-us/articles/42009840449175-Edit-a-Figma-Make-file) combined selection, annotations, property changes, conversation and code. Runnable behavior and a prototype connection call for different verification.
- [Figma Motion](https://www.figma.com/blog/introducing-figma-motion/) placed keyframes and a timeline beside artwork. [Figma Weave](https://www.figma.com/solutions/ai-video-animation/) described model steps, comparison and reusable video processing. Timeline order and processing dependencies answer different editing questions.
- Lovart's public material covered its [creation workflow](https://www.lovart.ai/docs/getting-started/how-lovart-works), [local edits](https://www.lovart.ai/docs/edit-your-design/advanced-ai-editing) and [export formats](https://www.lovart.ai/docs/export-your-assets/export-formats). It described video generation and MP4 output. The review did not test a signed-in editor or paid generation. The sources did not establish full multitrack editing, an open node editor or lossless recovery of an original layer tree from an image.

## Rendering references

The original implementation notes cited Figma's [gradient controls](https://help.figma.com/hc/en-us/articles/34208860210199-Use-gradients-as-a-fill-or-stroke), [fill stacks](https://help.figma.com/hc/en-us/articles/360041003694-Guide-to-fills) and [blend modes](https://help.figma.com/hc/en-us/articles/360040667874-Apply-blend-modes-to-layers-fills-and-effects) for paint behavior, and its [layer effects](https://help.figma.com/hc/en-us/articles/360041488473-Apply-effects-to-layers) and [effect API](https://developers.figma.com/docs/plugins/api/Effect/) for shadow and blur parameters. They recorded no separate review date or pixel comparison. [Canvas paint and effects](../../src/ash/sessions/contrib/canvas/README.md#paint-and-effects) documents the renderer's own limits.

## Desktop toolbar check, 2026-11-14

An earlier Windows x64 Desktop and App Server run at `a1e661125e` measured the Design toolbar center within 2 CSS px and a 16 CSS px gap between the Motion timeline and toolbar. Switching through Code, Draw and Design left one toolbar and hid the timeline. The record also reports a successful Desktop build after a language-pack limit fix.

The run used `.build/ash-playwright-mcp/artifact-toolbar.cjs` and recorded the report under `.build/ash-playwright-mcp/evidence/artifact-toolbar-2026-11-14T13-22-03-039Z/report.html` alongside two-window recordings and a trace. These were local build outputs. The run lacked ffmpeg and ffprobe, produced no captioned video and did not repeat the full unit-test compilation. Its measurements apply to that build. Today's [Motion editor](../../src/ash/sessions/contrib/motion/README.md) has its own player and toolbar.
