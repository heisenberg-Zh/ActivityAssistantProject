# 小程序轻量图标

本目录供实际小程序页面使用。14 个图标由 images/ui-icons-extracted/ 中对应的 512 × 512 透明 PNG 母版等比例缩小导出，没有重新绘制或改变图案。

- 输出：96 × 96 px，RGBA PNG，保留透明与半透明边缘。
- 总大小：146,618 bytes（约 143.2 KiB）；每张约 6.6–12.8 KiB，比原 128 px 版本减少约 31%。
- 页面渲染：image + mode="aspectFit"，不拉伸、不裁切。
- 活动列表：聚会、培训、户外、运动、其他，共 5 个类型；未知类型沿用“其他”。
- 数据统计：9 个统计图标；个人中心“我的数据”复用创建、日历、签到 3 个。
- 会议、搜索、时间、参与人数 4 个母版暂不接入；需要使用时再导出轻量版。

## 视觉与资源管理

图片自身为透明背景。活动类型与统计指标不再额外添加底板；图片直接呈现在页面卡片上，底色由卡片本身提供。

ui-html/icon-refresh-preview.html 的页面示意引用本目录。两个九宫格继续引用透明母版，并用棋盘格检查透明区域。预览姓名头像只作示意；实际用户头像、TabBar 和个人中心其他菜单图标均不在本次调整范围。

打包配置显式排除 images/ui-icons-extracted/、旧版 images/ui-icons/ 和 ui-html/，保留母版与预览用于本地维护，避免作为小程序发布资源。发布前仍需在微信开发者工具确认主包与分包体积。

回退时将三个页面的图标绑定及相关样式恢复至本次变更前，再删除本目录的轻量 PNG；无需执行数据库脚本或部署后端。请勿回退工作区原有的统计周期筛选等其他改动。

## Refresh v2 icons (integrated)

The mini-program pages now use the assets in `refresh-v2/`, exported from the approved icon artwork embedded in `ui-html/icon-refresh-preview-v2.html`. The 43 transparent 96 x 96 PNG color variants total about 122 KiB. Fifteen additional scene icons now cover locations, event numbers and fees, signup review and requirements, event descriptions, on-site codes, managers, organizers, registration management, allow/deny lists, activity reminders, and time. Existing legacy PNGs are preserved. Activity metadata reuses calendar/users; category icons, statistics cards, profile data, and menu entries use their semantic color variants.
