# ash-editor-view

编辑器开启 `editor.experimentalGpuAcceleration` 后，渲染进程按需加载这个 Rust/WASM 模块。每个 GPU 渲染策略独占一个 `GlyphFrame`。窗口内的编辑器共享模块实例和 Wasm 内存，各自保留上一帧的可见字形。

## 数据边界

- 原生 Rust App Server 按文档版本处理 Rope 编辑、Tree-sitter 解析和视口查询。语言服务提供语义标记。这里的绘制过程无需向 App Server 发送逐帧请求。
- 浏览器负责输入、字体测量、字形图集、选区与主题样式。浏览器对复杂文本分段并测量字素宽度，用 NaN 标记字素的后续 UTF-16 单元。等宽 ASCII 行只传文本和固定步长。
- Rust 的 `layout` 计算制表位、UTF-16 光标位置和需要查图集的非空白字形索引。返回数组的前 N + 1 项是设备像素坐标，余下是字形的起始偏移，N 为 UTF-16 长度。浏览器用这些坐标做亚像素字形查找和命中测试。
- Rust 将字形基线对齐到设备像素，用四个 f32 保存横纵坐标、字形编号和页号。WebGPU 着色器按相同的 16 字节布局读取。空白与回退到 DOM 的行不占绘制实例。

## 帧生命周期

`begin` 重置写入游标。既有行仅在样式、几何、图集和紧凑偏移仍有效时使用 `retain`。其他行由 `row` 重新排布并与上一帧比较。删除或插入会改变后续偏移，必要时重写整个后缀。每帧最多容纳 1,048,576 个可见字形，最多提交 32 段写入。

`finish` 返回实际绘制数量。缩短后的尾部不再参与绘制。更换 GPU 缓冲区时完整上传当前帧，其他情况只提交变化区间。每次调用 `writeBuffer` 时获取当前 Wasm 内存，避免跨内存增长保留失效视图。

每个编辑器单独跟踪已上传的图集页版本。只写入新增的字形元数据和覆盖这些字形的纹理矩形，替换纹理时重建全部页。背景和文字共享一个绘制通道与一次提交。可见行收到异步高亮时会请求重绘。

加载失败时继续使用原有的 WebGPU 策略。设备不可用、丢失或不支持的行走 DOM。关闭 GPU 时无需加载此模块。

## 验证

- `just verify ash-editor-view` 检查 Rust 模块和增量写入。
- `node build/python.ts -B build/browser_wasm.py` 生成浏览器绑定。
- `pnpm test:unit:prepared src/ash/editor/test/browser/gpuInfrastructure.test.ts` 验证实际 Wasm 绑定、WebGPU 上传、命中测试和回退。
