# User Instruction Memory

This file records user instructions, preferences, and teachings for reference in future interactions.

## Format

### User Instruction Entry
User instruction entries should follow this format:

[User Instruction Summary]
- Date: [YYYY-MM-DD]
- Context: [Mentioned scenario or time]
- Instructions:
  - [Content of user teaching or instruction, described line by line]

### Project Knowledge Entry
Entries discovered by the Agent during task execution should follow this format:

[Project Knowledge Summary]
- Date: [YYYY-MM-DD]
- Context: Discovered by Agent while performing [specific task description]
- Category: [Operations & Deployment|Build Methods|Testing Methods|Troubleshooting & Debugging|Workflow & Collaboration|Environment Configuration]
- Instructions:
  - [Specific knowledge points, described line by line]

## Deduplication Strategy
- Before adding a new entry, check for similar or identical instructions.
- If a duplicate is found, skip the new entry or merge it with the existing one.
- When merging, update the context or date information.
- This helps avoid redundant entries and keeps the memory file tidy.

## Entries

[User Instruction Summary]
- Date: 2026-11-22
- Context: User requested Chinese responses during the world-book fix follow-up.
- Instructions:
  - Reply in Chinese in future conversations.

[User Instruction Summary]
- Date: 2026-12-06
- Context: 用户要求独立调查真实用户反馈的交互故障。
- Instructions:
  - 排查 UI 故障时，从用户可见入口进行真实浏览器点击复现；内部函数调用和 mock 测试仅作为补充证据。
  - 预览验收时核对实际 served HTML、脚本与工作区版本，以及 Service Worker 和 HTTP 缓存更新；保留用户存储。
- 浏览器验证屏蔽外部付费网络，不读取密钥。

[User Instruction Summary]
- Date: 2026-12-17
- Context: 用户说「推送上去，我看看效果」后明确纠正：要推到 GitHub，不是本地预览。
- Instructions:
  - 用户说「推送」「推上去」时，执行 `git push` 推到 GitHub 远程仓库。
  - 不要把「推送上去」理解成本地预览部署。

[User Instruction Summary]
- Date: 2026-12-14
- Context: 用户反馈角色会凭表情包图名臆测画面，并要求简单处理。
- Instructions:
  - 此类问题优先用最小提示词修改解决，先确认请求实际携带的数据，再评估是否需要新增配置项或扩展数据管线。

[Project Knowledge Summary]
- Date: 2026-12-14
- Context: Discovered by Agent while checking concurrent static preview requests.
- Category: Operations & Deployment
- Instructions:
  - 预览服务并发加载资源偶发 404、单独请求正常时，检查后台终端的文件描述符上限。使用 1024 后可并发加载页面、脚本和样式。

[Project Knowledge Summary]
- Date: 2026-12-20
- Context: Discovered by Agent while syncing Android Capacitor assets.
- Category: Build Methods
- Instructions:
  - 修改网页源文件后运行 `npm run android:sync`，它会同时执行 `npm run prepare:www` 并把 `www` 同步到 `android/app/src/main/assets/public`。
  - 修改图标源文件后运行 `npx capacitor-assets generate --android --iconBackgroundColor '#803253' --splashBackgroundColor '#fef8f4'`。
  - 当前环境没有 `java` 和 Android SDK，APK 编译由 GitHub Actions 的 `Build Android APK` 工作流完成。
