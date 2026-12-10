/** Localized controls and feedback for the plugin catalog. */
import type { TranslateNS } from '@deepseek-ai/dsh-client-ui-slots/client'

/** Locale namespace registered by the plugin catalog. */
export const CATALOG_LOCALE = 'plugin-market-catalog'

/** Chinese copy for the plugin catalog. */
export const zh = {
  panel: '插件广场',
  connectors: '连接器插件',
  business: '业务插件',
  workflows: '工作流插件',
  other: '其他插件',
  install: '安装',
  installVersion: '安装 {title} {version}',
  incompatible: '不兼容',
  incompatibleDetail: '当前 DSH 版本与这个插件不兼容',
  provided: '内置',
  updateAvailable: '有新版',
  installed: '已安装',
  allDepartments: '全员适用',
  sourceSettings: '索引源设置',
  indexSources: '索引源',
  noSources: '还没有索引源，先加一个',
  sourcesUnavailable: '无法读取已保存的索引源。添加新地址会替换当前的索引源列表',
  remove: '删除',
  collapse: '收起',
  newSource: '新的索引源地址',
  sourceExample: 'http://…/index.json',
  add: '添加',
  firstSourceOnly: '只读取第一个索引源，修改后立即生效',
  loadFailed: '读取插件库失败',
  saveFailed: '保存索引源失败',
  loading: '正在读取插件库…',
  retry: '重试',
  allPlugins: '全部插件',
  departments: '部门推荐',
  noDepartments: '在索引的 metadata.labels 中声明部门，再为插件填写 metadata.labels',
  allCategories: '全部功能',
  categories: '功能索引',
  search: '搜索插件',
  emptyIndex: '这个索引里还没有插件',
  noMatches: '没有符合条件的插件',
  downloadOverride: '下载仓库覆盖',
  preferIndexRepository: '优先使用当前 Git 索引源仓库地址',
  customRepository: '自定义覆盖仓库地址（可选）',
  customRepositoryHint: '自定义地址优先，可填 https://github.com/<org>/<repo>.git 或 SSH 仓库地址',
  invalidRepository: '请输入完整的 HTTP、HTTPS 或 SSH 仓库地址，去掉凭证、查询参数和片段。SSH 可带用户名',
  overrideActive: 'Git 插件安装将从 {repository} 下载',
  gitIndexRequired: '当前第一个索引源没有可用的 Git 仓库地址',
}

/** English copy for the plugin catalog. */
export const en: Record<keyof typeof zh, string> = {
  panel: 'Plugin catalog',
  connectors: 'Connectors',
  business: 'Business plugins',
  workflows: 'Workflow plugins',
  other: 'Other plugins',
  install: 'Install',
  installVersion: 'Install {title} {version}',
  incompatible: 'Incompatible',
  incompatibleDetail: 'This plugin is incompatible with the current DSH version',
  provided: 'Built in',
  updateAvailable: 'Update available',
  installed: 'Installed',
  allDepartments: 'All departments',
  sourceSettings: 'Index source settings',
  indexSources: 'Index sources',
  noSources: 'Add an index source to see plugins',
  sourcesUnavailable: 'Could not read the saved index sources. Adding a URL replaces the current source list',
  remove: 'Remove',
  collapse: 'Collapse',
  newSource: 'New index source URL',
  sourceExample: 'http://…/index.json',
  add: 'Add',
  firstSourceOnly: 'The catalog reads the first index source and applies changes immediately',
  loadFailed: 'Could not load the plugin catalog',
  saveFailed: 'Could not save index sources',
  loading: 'Loading the plugin catalog…',
  retry: 'Retry',
  allPlugins: 'All plugins',
  departments: 'Departments',
  noDepartments: 'Declare departments in the index metadata.labels and assign them in each plugin’s metadata.labels',
  allCategories: 'All categories',
  categories: 'Categories',
  search: 'Search plugins',
  emptyIndex: 'This index has no plugins yet',
  noMatches: 'No plugins match your filters',
  downloadOverride: 'Download repository override',
  preferIndexRepository: 'Prefer the current Git index repository',
  customRepository: 'Custom override repository URL (optional)',
  customRepositoryHint: 'A custom URL takes priority. Use a GitHub URL such as https://github.com/<org>/<repo>.git or an SSH repository URL',
  invalidRepository: 'Enter a complete HTTP, HTTPS, or SSH repository URL without credentials, a query, or a fragment. SSH can include a username',
  overrideActive: 'Git plugins will install from {repository}',
  gitIndexRequired: 'The first index source has no usable Git repository URL',
}

declare module '@deepseek-ai/dsh-client-ui-slots/client' {
  interface LocaleNamespaceMap {
    /** Controls and feedback for the plugin catalog. */
    'plugin-market-catalog': keyof typeof zh
  }
}

/** Translator for the plugin catalog locale namespace. */
export type CatalogTranslate = TranslateNS<typeof CATALOG_LOCALE>
