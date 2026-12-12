# Workbench 对齐

- 区分工作台外壳、Part、窗格、编辑器承载、跨功能服务和单项贡献。检查共享职责是否被错误放入某个贡献，或产品装配是否进入通用工作台。
- 一个贡献从单一 `.contribution.ts` 入口注册。跨贡献调用通过共同的公开契约，不进入其他贡献的内部文件。
- 结合 `workbench.common.main.ts`、`workbench.desktop.main.ts` 和 `workbench.web.main.ts` 的实际导入，核对共享、桌面和 Web 环境分别装载哪些服务与贡献。验证受影响环境的注册生效、行为触发和关闭释放。
