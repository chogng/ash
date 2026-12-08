# ash-environment

- 定义执行环境身份 `EnvironmentId`，供文件、工具、终端和协议共同使用。
- `LocalFileDriver` 由宿主绑定本进程承载的环境，负责路径探测和目录对象绑定；远端进程可承载远端文件环境。
- `Directory` 保留目录句柄、对象身份和写锁；路径重新绑定后旧绑定失效。
- 不签发权限，不拥有 Session 或连接生命周期。
