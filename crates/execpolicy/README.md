# `ash-execpolicy`

`ash-execpolicy` 合并 Host、Organization、User 和 Directory 四类规则，生成带版本标识的只读策略快照。
它只检查宿主提供的结构化动作。[行动策略](../action-policy/README.md)负责最终执行决定和授权绑定。
跨 crate 的权限约束见[权限说明](../../docs/permissions.md)。

## 规则匹配

[ash-execpolicy-rules](../execpolicy-rules/src/lib.rs) 在内存中匹配规则，不读取配置文件。
[命令前缀规则](../execpolicy-rules/src/rule.rs)负责校验程序名和参数选项，支持逐参数的 Unicode 规范化与大小写折叠。
[`Policy`](../execpolicy-rules/src/policy.rs) 负责合并规则、验证正反例和求值。它优先匹配完整程序名，
仅在未命中且显式启用[宿主路径匹配](../execpolicy-rules/src/policy/host_executable.rs)时尝试文件名，最后才调用兜底判断。
多条命令取最严格的决定，保留每条命令的匹配记录。[受管规则检查](../execpolicy-rules/src/policy/requirements.rs)验证叠加后的策略是否仍满足原有限制。

Ash 的 `ExecPolicySelector` 复用该库的参数模型和网络目标规范化，并保留以下约束。

- `command_prefix` 按 argv 逐项精确匹配。`one_of` 可用于任意位置，包括程序名。
  配置中的 `git` 不会自动匹配 `GIT` 或 `/other/git`。只有宿主确认可用前缀授权且同一条规则覆盖
  所有子命令时，组合命令才能获得前缀授权。任一子命令命中限制就会触发该限制。
- 网络规则支持 `http`、`https`、`socks5_tcp` 和 `socks5_udp`。`https_connect` 和
  `http-connect` 归入 `https`。DNS 后缀按标签边界匹配。主机可以包含端口或使用带方括号的 IPv6。
  显式端口与主机内的端口必须一致。通配符、URL、无效端口和未知协议会使快照构造失败。
- 在所有命中的规则中，优先级从高到低为 `Deny`、`RequireSandbox`、`RequireApproval`、
  `AllowUnsandboxed`、`Continue`。更低信任层无法覆盖更严格的限制。没有匹配时，
  快照默认值只允许 `Continue` 或 `Deny`。

## 配置与执行

1. [ash-config](../config/src/exec_policy.rs) 将用户 `config.toml`、目录 `.ash/config.toml`
   与宿主和组织规则组合为 `ExecPolicyLayer`。目录规则不能授予无沙箱执行权限。
2. `ExecPolicySnapshot::new` 规范化并验证规则，按层排序后计算 `ExecPolicyRevision`。
   App Server 在运行时安全点更新快照。策略版本参与动作授权绑定。
3. `ExecPolicySnapshot::evaluate` 对 `ExecPolicySubject` 求值，返回最终效果、来源和全部命中记录。
   `ash-action-policy` 根据求值结果、沙箱能力和审批策略作出执行决定。
4. `ExecPolicyAmendment::apply` 只在预期版本一致时修改 User 层并生成新快照。配置服务负责持久化。

## 验证

```sh
just verify ash-execpolicy-rules
just verify ash-execpolicy
```
