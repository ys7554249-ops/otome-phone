# 实施设计

## 数据
现有 store 键 `contactGroups_<personaId>` 保存 `{groups:[{id,name}],collapsed:[id]}`；默认组使用空字符串 id 并由读取函数合成。角色可选 `contactGroupId` 字段保存归属，归属只在所属马甲分组中解析。读取无迁移写入，未知 id 回退默认组。

## 交互
微聊列表增加原生按钮“管理分组”，使用现有 showModal 外观，提供名称表单、重命名/删除和每位联系人的归属 select。删除需要确认。分组标题为原生 button，带 aria-expanded、计数，重绘后恢复焦点。管理弹窗支持 Escape 关闭、Tab 焦点循环及关闭后焦点恢复。

## 生命周期兼容
角色新建及角色卡导入缺省进入默认组；角色快照保留字段，同马甲有效引用继续使用，跨马甲或孤立引用显示默认组。整档复制和全量备份已经遍历存档键，无需新的导入导出协议。软删除及恢复保持归属，分组删除清除该马甲内含隐藏/已删除角色的引用。保留既有搜索包含已删除联系人的语义及列表顺序；群聊页面不变。

## 验证待办
- [x] 真实函数 mock store 测试 CRUD、校验、归属、隔离与序列化。
- [x] 浏览器 DOM 测试键盘、移动视口、搜索、刷新、全量导入导出。
- [x] 全量离线测试、脚本语法与 git diff whitespace 检查。

验证：`node --test tests/*.test.js` 共 297 项，295 通过、2 项既有可选浏览器用例跳过、0 失败。`node tests/contact-groups.browser.js` 使用真实页面和 IndexedDB，全部网络通过 Playwright route mock/阻断。独立旧浏览器脚本、实机 Safari/Android WebView、多标签页同时编辑及超大联系人列表性能未验证。
