# Studio（占位）

本地生成器网页，拥有者 **W2**（里程碑 M2）。

- 技术栈：Vite + React + TypeScript，纯前端调守护进程 REST/WS。
- 规则：功能页放 `src/features/<feature>/`，公共组件/主题放 `src/shared/**`；注册点 `src/features/index.ts` 为追加式共享文件。
- 本目录当前无 `package.json`；M2 启动时由 W2 创建，并一次性声明对各功能包的依赖。
- 详见 `docs/WORKSTREAMS.md` §4（W2/W3/W4/W5/W6）。
