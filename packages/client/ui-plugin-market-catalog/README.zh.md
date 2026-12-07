# @deepseek-ai/dsh-client-ui-plugin-catalog

「插件」页的**插件广场**标签页：按部门推荐和功能索引，以卡片网格浏览配置好的插件库。

## 实现

页面通过现成的 `pluginMarket` Remote 只读**第一个**索引源，画出三块区域：

- **部门推荐**（左侧栏）——每个已声明的 `metadata.labels` 一个条目，外加**全部插件**。不声明标签的插件视为全员适用，出现在每个部门下。
- **功能索引**（顶部 chips）——已声明的 `metadata.categories`，外加**全部功能**。一个插件只声明一个 category，所以这条轴天然单选。
- **卡片**——图标、标题、版本、一句话说明、部门名，以及由「插件」页自己负责的安装/已安装动作。

搜索框右侧的齿轮展开索引源编辑器：列出、添加、删除索引源，写的是 `pluginMarket.setIndexes`，和原「发现」标签页同一份配置。

## 配置

两条分类轴都写在插件库的 `index.json` 里，加部门或加功能都不用改代码。

```json
{
  "format": 1,
  "title": { "zh-cn": "ZT-061433 插件库" },
  "metadata": {
    "categories": {
      "connector": { "title": { "zh-cn": "连接器插件" } },
      "business":  { "title": { "zh-cn": "业务插件" } },
      "workflow":  { "title": { "zh-cn": "工作流插件" } },
      "other":     { "title": { "zh-cn": "其他插件" } }
    },
    "labels": {
      "quality":    { "title": { "zh-cn": "质量部" } },
      "production": { "title": { "zh-cn": "生产部" } }
    }
  },
  "plugins": [
    {
      "name": "@ztt/dsh-tool-postgres-connector",
      "description": { "zh-cn": "只读连接 MES 生产库，其他插件靠它查数据" },
      "metadata": { "category": "connector", "labels": ["quality", "production"] }
    }
  ]
}
```

插件用到的每个 id 都必须先声明，否则整份索引校验失败。不写 `labels` 表示全员适用。

## 已知取舍

- 只读第一个配置源；多源部署通过齿轮面板切换，不在顶栏放下拉。
- 部门是推荐不是权限：任何插件都能在**全部插件**里安装。
