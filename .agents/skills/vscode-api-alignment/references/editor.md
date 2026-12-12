# Editor 对齐

沿 `CodeEditorWidget`、输入入口或已注册的 contribution 追踪实际操作，区分 model、ViewModel、View 和 controller 各自控制的状态、失效通知、调度和释放。涉及编辑命令时先核对命令契约、纯操作和模型，再检查控制器、编辑器入口与注册。不要为标准 `ICommand` 新设 `editorEditCommand.ts` 汇总不同职责。

## 职责核对示例

- 格式化请求分别检查 `common/languages.ts` 的 provider 契约、`common/services/languageFeatures.ts` 的共享注册表、`contrib/format/browser/format.ts` 的选择与请求编排，以及同目录的 `formatActions.ts` 和 `formattingEdit.ts` 的命令与提交。公共注册表从贡献模块导入 provider 类型会颠倒依赖。
- 核对滚动条委托时，从差异编辑器的 `overviewRulerFeature.ts` 指针事件追到 `CodeEditorWidget`、`View`、`EditorScrollbar` 和共享滚动组件。验证事件实际改变编辑器滚动位置。`getDomNode()` 返回的节点必须由对应组件管理，不能借用父视图节点或为了签名增加包裹层。
- Editor 调查中遇到断点装饰，先查双方的 `workbench/contrib/debug/browser/breakpointEditorContribution.ts`。缺少名为 `debugBreakpointDecorations.ts` 的文件不构成新建文件或询问用户的理由。未授权 Workbench 修改时只报告跨层依赖。

## 只读工具

在仓库根目录选用相应命令。文件集合脚本接受相对 Editor 根目录的子目录，省略时比较整个 Editor。两侧根目录必须存在，子目录可以仅在一侧存在。

```sh
node .agents/skills/vscode-api-alignment/scripts/audit-editor-file-set.mjs contrib/format
node .agents/skills/vscode-api-alignment/scripts/compare-editor-api-members.mjs browser/view.ts::View common/editorCommon.ts::EditorType
node .agents/skills/vscode-api-alignment/scripts/check-editor-alignment.mjs --structure-only
```

成员报告按输入顺序展示，支持多个 `文件::声明`。它比较声明中的成员名，包括 protected 成员和对象字面量的键。Editor 内可解析的本地基类成员可满足上游公开成员，基类额外成员只在基类报告。同名接口优先于服务标识。缺少文件或声明以 `-` 标记，不能据此判定行为差异。

## 实施验证

用 `node .agents/skills/vscode-api-alignment/scripts/check-editor-alignment.mjs` 加下表中的一个选项。该入口汇总 Editor 文件集合、CSS 审计、`git diff --check`、`typecheck:stanza`、所选测试和新增未跟踪 `.js` 检查。全层统计不扩大当前调查范围。

| 受影响的行为 | 参数 | 仓库入口 |
| --- | --- | --- |
| 无浏览器依赖 | `--test=unit` | `test:editor:unit` |
| 浏览器交互或渲染 | `--test=browser` | `test:editor:browser` |
| 同时涉及两者 | `--test=all` | `test:editor`，含单元、浏览器和 Stanza 测试 |

`--full` 展开文件与 CSS 路径。`--structure-only` 跳过类型和行为检查，不能与 `--test` 同用。省略 `--test` 不能作为行为验证。`tsconfig.renderer.json` 保持 `noEmit: true`。若编译被范围外错误阻塞，列出实际错误和未运行的测试，继续运行可用的相关定向检查，不跳过类型检查来宣称通过。
