# 应用保护与工作室验证

日期：2026-12-06

- 全量 Node：313 项，311 通过，2 项已有浏览器条件测试跳过，0 失败。
- `desktop-protected.browser.js`：320/390/1280 三种宽度各 22 个应用，通过真实主题入口、方案库标签、导入文件选择器、刷新及图标点击验证原路由，共 66 次。编辑器无应用移除或局部 CSS 控件。
- `desktop-removal-entry.browser.js`：390 新数据与 320 旧卡片，各 12 个原装饰/信息组件逐项移除、预览、应用、刷新、恢复；安全模式及缺少 CSSScopeRule 的默认样式回退通过。
- `desktop-all-pages.browser.js`：三尺寸的 12 组件移除恢复、多实例、跨页、CSS 伪元素/media/keyframes、错误保留、沙箱、取消与存档隔离通过。
- `desktop-layout.browser.js`：三尺寸拖动、触控取消、键盘、尺寸层级、预览一致性、持久化、图片库、美化和全量备份导入、恢复通过。
- `desktop-feedback.browser.js`：320/390 双头像 PNG/JPEG、WebP Image 解码回退、上传失败保留、颜色对比提醒、取消、刷新及长按取消通过。
- 核心 `css-preview.browser.js`、`avatar-decorations.browser.js`、`contact-groups.browser.js` 与 SW 升级回归通过。测试屏蔽外部网络，无真实付费服务调用。
- 公网首页、desktop-widgets.js、desktop-studio.js、desktop-widgets.css、sw.js 均 HTTP 200，响应与工作区字节一致。沿用 8000 预览服务。

## 截图与边界

- `/tmp/opencode/studio-library-{320,390,1280}.png`：图库。
- `/tmp/opencode/studio-panel-{320,390,1280}.png`：编辑面板。
- `/tmp/opencode/studio-home-{320,390,1280}.png`：应用后首页。
- 三尺寸测量卡片无横向溢出，900px 高视口底栏底边为 900px；配色预设与低对比提醒通过自动化验证。
- 当前工具列表缺少 image_analysis_upload_url，图片理解审查未执行；截图生成及 DOM 测量不等同于视觉审查通过。
- 保留全局主题 CSS；极端全局 CSS 遮挡不在局部入口保护保证内。
- 中途并行测试出现首页加载/触控取消超时，单独重跑和最终顺序回归通过。应用入口套件使用后台 480 秒时限完成三尺寸验证。
- 本次无 commit、push，保留原未提交改动。
