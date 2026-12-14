# DSH bundle 模板

此目录是 `@boundary-manager/adapter-dsh` 的生成器输入（W2）。生成器会：

- 把 `package.json` 的版本、`engines.dsh` 与 `files` 替换为当前配置；
- 把编译后的插件入口与 `@boundary-manager/*` 的策略内核、守卫规则、适配器复制成自包含 ESM 模块图（`bundle/index.js` + `plugin.js` + `shield/*.js`），运行时不依赖工作区 node_modules；
- 生成/写入 `policy.snapshot.json`、`locale/*.json`、`icon.svg`、`docs/DETAIL*.md` 与 `docs/preview.svg`；
- 在产物根目录生成 `MANIFEST.json`（所有文件的 sha256）。

`index.js` 是最终产物的入口包装，重新导出 `plugin.js` 中的 `apply`/`inject`。
