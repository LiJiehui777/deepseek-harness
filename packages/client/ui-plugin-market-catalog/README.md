# @deepseek-ai/dsh-client-ui-plugin-catalog

Plugins page tab **插件广场**: browse the configured plugin market by department recommendation and function index as a card grid.

## How it works

The page reads only the first configured index source through the existing `pluginMarket` Remote and draws three regions:

- **部门推荐** (left rail) — one entry per declared `metadata.labels` id, plus **全部插件**. A plugin that declares no label applies to everyone and appears under every department.
- **功能索引** (toolbar chips) — the declared `metadata.categories` ids, plus **全部功能**. A plugin declares exactly one category, so the axis is single-valued by construction.
- **cards** — artwork, title, version, one-line description, department names, and the install or already-installed action the Plugins page owns.

A gear button beside the search box opens the index-source editor: list, add, and remove sources. It writes through `pluginMarket.setIndexes`, the same setting the Discover tab used.

## Configuration

Both axes live in the market index document, so no code change is needed to add a department or a category.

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

Every id used by a plugin must be declared, or the whole index fails validation. Omitting `labels` marks a plugin as applying to everyone.

## Known limitations

- Reads only the first configured source; a deployment with several sources switches between them through the gear panel instead.
- Departments are recommendations, not permissions: any plugin stays installable from **全部插件**.
