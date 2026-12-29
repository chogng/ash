# IndexRail

[IndexRail](browser/indexRail.ts) 在内容边缘显示有序条目的索引。视图提供条目、稳定的 ID、条目内容和选中回调。组件负责标记、列表、焦点、键盘导航、滚动和动画。

```ts
const rail = this._register(new IndexRail<Section>(host, {
	label: sectionsLabel,
	getId: section => section.id,
	getLabel: section => section.title,
	onSelect: id => this.revealSection(id),
}));
rail.setItems(sections);
rail.setActive(currentSectionId);
```

Use `placement: 'horizontal'` for a persistent row such as the [Motion storyboard](../../../sessions/contrib/motion/browser/motionStrip.ts). The rail retains items by ID and manages selection, focus and keyboard navigation. The renderer supplies item widths and pointer gestures. During a drag, call `setActive(id, false)` to keep the viewport steady.

数据变化后调用 `setItems`。组件默认跟随容器高度，使用独立滚动视口的视图可以传入第二个参数指定可用高度。滚动或切页后调用 `setActive` 更新当前位置。这个方法不会触发 `onSelect`。

浮层收起时，`setItems` 更新标记并释放已移除的条目。[IndexRailList](browser/indexRailList.ts) 的浮层和内嵌网格都通过 [ListView](../../../base/browser/ui/list/listView.ts) 挂载可视范围及上下各两行缓冲。标尺只显示选中的分组。

内嵌网格通过 [GridList](../../../base/browser/ui/list/gridList.ts) 将一维数据按行排列。`setInlineHost(host, layout)` 接收最小列宽和根据列宽计算条目高度的函数。网格按容器可用宽度和列间距计算列数，每行取最高条目的高度。宽度变化后，焦点与当前位置跟随条目 ID，滚动位置以原可视区首行的第一项为准。

[展开动画](browser/indexRailOverlay.ts) 通过 `ListView` 的行位置和高度计算短线与条目的对应关系。键盘导航按数据索引定位，先滚动到目标行，再聚焦对应按钮。

## 展示方式

- `beside` 为默认模式。悬停短线可在旁边预览完整列表。短线合并时，点击会跳到该组第一项。
- `ruler` 按 `getPosition` 返回的相对位置排布标记，用 `getMarkLabel` 描述每组内容。点击标记只展开该组。
- 聊天时间线的 Gutter 和 Slides 共用 `overlay`。列表从短线原位展开，覆盖短线和翻页按钮。鼠标打开时定位到指针所在条目，键盘打开时定位到当前项。启用减少动态效果后直接切换状态。

## 自定义条目

普通文本列表使用 `getLabel`。富内容列表使用 `createItem`。组件按 ID 复用已挂载和已缓存的行，移除条目或淘汰缓存时释放 `store` 中的资源。同一 ID 再次进入视口时可能重新创建渲染器。`update(item, index, previous)` 接收新数据、当前顺序和该渲染器上一次的数据。

- [聊天时间线](../chat/browser/promptTimeline/promptTimelineRail.ts) 在展开后读取提问和改动统计。[提问条目](../chat/browser/promptTimeline/promptTimelineCard.ts) 返回包含主按钮和辅助操作的 `element`。通过 `action` 创建的按钮会收起列表并执行自己的回调。左右方向键在主按钮和辅助操作之间移动。
- [Slides](../../../sessions/contrib/slides/browser/slidesView.ts) uses one renderer for slide numbers and thumbnails in the popup and grid. With `selectOnNavigate` enabled, arrow keys change slides. Pass `undefined` as the first argument to `setInlineHost` to restore the popup.

`onSelect(id, source)` 的来源为 `activate`（确认条目）、`navigate`（方向键导航）或 `step`（前后翻页按钮）。视图可据此决定何时返回编辑器。
