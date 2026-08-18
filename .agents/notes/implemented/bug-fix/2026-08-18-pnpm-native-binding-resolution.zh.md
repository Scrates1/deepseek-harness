# Agent Note: 从入口包解析原生绑定

Status: implemented

[English](2026-08-18-pnpm-native-binding-resolution.md) | 中文

## Problem

发布的 `dsh` CLI 安装 `node-addon-require-builtin`；该包把平台选择委托给 `node-addon-native-custom-loader`，并把选中的原生包作为自己的可选依赖。custom loader 从自身模块位置执行平台包的 `require()`。npm 与 pnpm 的本地虚拟存储通常会在这条祖先路径上暴露一份提升后的副本，但 pnpm 的全局虚拟存储会给 custom loader 单独的内容寻址包根目录。平台包仍已安装且对 `node-addon-require-builtin` 可见，却对 custom loader 不可见，因此入口抛出 `No usable native binding found`。

Cordis 把原生桥接视为可选项，并在没有 Node 内部 ESM loader 的情况下继续运行。随后，裸插件导入从 vendored Loader 包而非 profile 或已安装应用的位置解析，导致磁盘上实际存在的包又产生次生 `Cannot find module` 错误。

## Decision

`ModuleLoader` 保持现有解析顺序：显式暴露的 Node 内部模块优先，其次是正常的 `node-addon-require-builtin` 入口。如果入口失败，Loader 解析该入口导出的 `package.json`，创建锚定于此的 `require`，让 `node-addon-native-custom-loader` 给出当前平台包名称，再从入口的依赖目录加载该平台包。Loader 直接调用得到的绑定。

平台包仍是 `node-addon-require-builtin` 的可选依赖；Cordis 不在自己的 manifest（元数据清单）中重复平台矩阵。已修复的原生入口仍会在第一次尝试中胜出，因此锚定路径是兼容回退，而不是并行的另一套 loader。

## Alternatives considered

**让 Cordis 直接 require 每个平台包。** 被拒绝：Cordis 会重复原生包的平台与 libc 选择规则，还必须自行声明全部平台产物。

**要求 pnpm 用户启用提升或关闭全局虚拟存储。** 被拒绝：安装拓扑不是 Loader API 的组成部分，修改用户级 pnpm 设置还会影响无关的包。

**等待新的原生入口版本。** 被拒绝：已经发布的 DSH 版本会接受具有该依赖布局的原生入口版本。把回退保留在集成位置可以保护这些版本，并在入口包自行解析绑定后保持不活动。

**使用 `--expose-internals` 重新启动 DSH。** 被拒绝：这会让 Node 内部访问参数进入每个启动器和子进程，而不是从声明该依赖的所有者处解析已安装依赖。

## Consequences

仅当正常原生入口失败后，兼容回退才会额外执行三次包解析；显式禁用可选包加载时，该回退保持不活动。如果两条原生路径都失败，Loader 保留普通动态导入行为及现有的可选对等依赖（peer dependency）语义；本次变更不会扩大原生平台支持范围，也不会改善最终诊断。

`apps/cli/tests/native-loader-layout.spec.ts` 把三个真实包复制到彼此分离的根目录，只在声明平台包的入口所有者下链接该包，证明未经修正的入口无法加载它，并要求 `ModuleLoader.fromInternal()` 在没有 `--expose-internals` 或环境 Node 搜索路径的情况下成功。
