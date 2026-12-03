# 小红书话题自动转蓝 (XHS Tag Bluer)

**TL;DR**：解决小红书网页版创作者中心（`creator.xiaohongshu.com`）复制粘贴正文后底部 `#话题` 全部变成黑色死字、必须逐个点击末尾重新选择的痛点。粘贴含 `#话题` 的整段文案后自动（或点击工具栏「`# 话题转蓝`」按钮）逐个唤起官方话题联想并转换为带 `topic_id` 的蓝色有效节点；零网络外发、零第三方依赖、**绝不自动点发布**。

---

## 1. 核心能力

1. **粘贴无感转蓝**：保留 `TipTap / ProseMirror` 原生粘贴分段与空行，粘贴后自动扫描正文中未转蓝的 `#标签`，逐个唤起 `#creator-editor-topic-container` 官方下拉框并点选精确匹配项。
2. **手动兜底按钮**：在编辑器底部「`# 话题`」「`@ 用户`」「`表情`」旁注入原生风格 **「`# 话题转蓝`」** 胶囊按钮，打开历史草稿或中途停止后可随时一键补转。
3. **精确词优先防误选**：优先匹配词名完全一致的官方已有话题，无同名官方话题时自动匹配同名「新建话题」，避免 `#英语` 误点成 `#英语学习`。
4. **防风控硬边界**：
   - 仅声明 `https://creator.xiaohongshu.com/*` 与 `storage` 最小权限；
   - 默认每个标签间隔 `80～120ms`（约 `0.1s` 极速档，可在右上角插件弹窗切换极速 / 快速 / 稳健三档）；
   - 自动遵守单篇笔记最多 `10` 个话题上限；
   - **任何情况下绝不点击「发布」或「暂存离开」按钮**，转蓝完成后停在编辑页由本人检查发布。

---

## 2. 安装使用（30 秒装好）

1. 克隆本仓库，或在 [Releases](https://github.com/kaixinbaba/xhs-tag-bluer/releases) 下载最新源码解压到本地固定目录：
   ```bash
   git clone https://github.com/kaixinbaba/xhs-tag-bluer.git
   ```
2. 在 Chrome / Edge 地址栏打开 `chrome://extensions/`，开启右上角 **「开发者模式」**。
3. 点击左上角 **「加载已解压的扩展程序」**，选择 `xhs-tag-bluer` 目录即可生效。
4. 打开小红书创作服务平台发布页（上传视频或上传图文），像平时一样直接 `Cmd+V` / `Ctrl+V` 粘贴带 `#话题` 的完整正文即可自动变蓝。

---

## 3. 开发与自动化测试

```bash
# 安装测试依赖（仅开发态使用 Playwright，插件本身零依赖）
npm ci

# 1. 运行纯函数单元测试与 Manifest 最小权限审计
npm test

# 2. 启动真实无头 Chromium 加载扩展运行端到端测试
npx playwright install chromium
npm run test:e2e

# 3. 打包可发布的干净 .zip 压缩包
npm run pack:zip
```

---

## 4. 开源协议

[MIT License](LICENSE)
