# 澡盆空战模拟器 (Bathtub BVR Simulator)

中文 | [English](docs/en/README.md)

基于 TypeScript + Three.js + Vite 的 3D 超视距（BVR）空战模拟器。

## 快速启动

需要 **Node.js 18+** 与 **npm**。

```bash
# 1. 安装依赖
npm install

# 2. 启动本地开发服务器（默认地址 http://127.0.0.1:5173）
npm run dev

# 可选：自定义监听地址与端口（如局域网访问或更换端口）
npm run dev -- --host 0.0.0.0 --port 8080
```

常用命令：

```bash
# 类型检查与生产构建（输出至 dist/）
npm run build

# 预览生产构建产物（同样支持通过 --host / --port 指定地址与端口）
npm run preview
npm run preview -- --host 0.0.0.0 --port 4173

# 运行全部单元测试
npm test
```

> 提示：`vite.config.ts` 中默认设置 `strictPort: false`，端口被占用时会自动顺延到下一个可用端口；如需在端口冲突时直接报错退出，可加上 `--strictPort`。

## 文档

详细说明位于 [`docs/`](docs/) 目录：

- [项目架构说明](docs/architecture.md)：目录分层、主循环数据流、核心仿真子系统与 20 个默认模组清单。
- [创建外部模组指南 (`external_modules`)](docs/creating-external-modules.md)：模组自动发现机制、`GameModule` 协议、合并规则及各类外部模组开发示例。
