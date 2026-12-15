---
name: model-reasoning-updates
description: 跟进 Ash 各供应商的推理档位、默认值、说明和特殊模式。用于核对官方更新、新型号接入、同步订阅目录，或排查模型选择器与实际推理请求不一致。
---

# 推理档位更新

从仓库根目录运行 `python3 .agents/skills/model-reasoning-updates/scripts/inventory.py`。参数可限定供应商，例如 `openai anthropic`。输出是本地基线，保留没有档位的型号。按供应商、准确模型 ID 和连接分别记录变化。只要求检查时交付差异，要求更新时继续修改并验证。

## 复核

- 从[推理对照](../../../docs/models/ash-host-models.md)的官方链接进入具体型号页、请求参考和更新记录。检查跳转后的型号，迁移指南可能已指向新一代。记录复核日期、直接链接、支持集合、默认值和互斥条件。无法确认的旧型号保留现有声明并注明缺口。
- 分开记录 API 省略参数的行为、Ash 的目录默认值和订阅接入返回的值。订阅通过当前连接的模型列表复核。缓存只能说明曾经观测到的值。对照本机 Codex 时仅提取模型标识和档位相关字段。
- 逐项追踪新值从选择器到请求体的变化。检查是否为固定 effort、产品预设、思考开关或预算，是否依赖工具、额外指令、权限和持续执行能力。检查能否与 Ultra 同时选择。对照[模型声明规范](../../../crates/model-provider-info/docs/model-template.md)更新核对结果。涉及字段设计时沿用 [model-provider-fields](../model-provider-fields/SKILL.md)。

## 更新与验证

- 在 `crates/model-provider-info/models/` 调整对应行，保留每档说明和顺序。新增首行会影响首次配置时的默认模型。检查现有用户选择和旧型号仍可恢复。
- 订阅返回完整档位列表时，验证缺失档位会撤回、同档缺失说明可回填、无效默认值不会生效。检查旧缓存是否丢弃过新档位。接入层需覆盖普通请求、特殊模式、缺少必要能力和不支持该模式的连接。
- 用 [rust-development](../rust-development/SKILL.md) 的验证流程检查受影响包。模型声明变更运行 `just generate-model-catalog-schema --check`。确认 App Server、桌面端和 TUI 只显示可用选项，每个预设只有一个入口。报告已更新项、待确认项、测试结果和未实测的接入方式。
