# DSH Workspace Router

> 面向 DeepSeek Harness（DSH）的智能 Workspace 路由插件：自动纳管工作区、保持会话上下文，并基于别名、历史 Session 与真实任务记录选择最合适的项目。

`dsh-workspace-router` 在外部消息进入 Agent **之前**决定它应该交给哪个 Workspace。它把 DSH Workspace 扩展为可持续工作的项目域，让来自飞书、Telegram、钉钉等不同渠道的对话能够稳定回到正确的 Workspace 与 Session。

当前版本：`v0.2.0`

## 为什么需要它

当 DSH 同时管理多个 Workspace 时，渠道适配器通常只知道“收到了一条消息”，却不知道这条消息属于哪个项目，也难以保证后续的“继续修改”“再简洁一点”仍进入原来的 Session。

Workspace Router 在渠道与 Agent 之间增加一个轻量路由层：

```text
外部消息
   │
   ├─ 已有 Focus ── 未明确切换项目 ──→ 继续原 Workspace / Session
   │              └─ 显式点名其他项目 ─→ 切换 Focus
   │
   └─ 无 Focus ──→ 项目 ID / Alias ─→ Routing Fingerprint ─→ Assistant fallback
                                      （BM25）
```

路由器只负责**选择目标并保存 Focus**。Agent 的创建、恢复、模型选择与消息投递仍由渠道适配器负责。

## 核心能力

- **Workspace 自动纳管**：以 DSH `workspaceRegistry` 为事实来源；创建 Workspace 后即可参与路由，无需额外注册。
- **冷启动路由**：从 Workspace 名称、路径、别名、Routing Seed 和既有 Session 历史生成初始画像。
- **任务驱动的动态画像**：完成任务后记录 request 与 summary，路由能力会随实际使用逐步演化。
- **Conversation Focus**：同一外部对话默认持续进入同一个项目 Session，适合连续修改和多轮协作。
- **明确跨项目切换**：只有显式命中另一个项目 ID 或别名时，才会从当前 Focus 切换过去。
- **项目生命周期**：支持 `active`、`archived`、`inactive` 三种路由状态，不必删除 Workspace 就能暂停路由。
- **跨项目协作**：支持后台调用另一个项目完成子任务，并通过 `art://` URI 显式引用产物。
- **渠道无关**：路由输入只有 `channel`、`conversationId` 和纯文本，可接入任意消息渠道。

## 路由模型

每个自动发现的 Workspace 都有一个轻量 Routing Profile：

```text
Workspace Identity   title / path
Aliases              用户常用称呼
Routing Seed         领域关键词
Bootstrap Terms      Workspace 身份 + 既有 Session 历史
Task Fingerprint     已完成任务的 request + summary
Route Status         active | archived | inactive
```

消息按以下优先级路由：

1. **显式别名**：消息命中项目 ID 或 Alias，直接进入对应项目。
2. **Routing Fingerprint**：使用 BM25 对 Bootstrap 与 Task Fingerprint 进行加权检索。
3. **Assistant fallback**：没有候选达到阈值时返回 `null`，由渠道适配器投递到自己的默认 Session。

默认字段权重如下；它们通过词频复制近似实现，不是严格的线性加权：

| 字段 | 权重 |
| --- | ---: |
| Alias | 3 |
| Routing Seed | 2 |
| Task Request | 1.5 |
| Bootstrap Terms | 1.5 |
| Task Summary | 1 |

英文文本使用单词分词，中文文本使用 2–3 字符 n-gram。

## 要求

- Node.js `>= 22`
- DeepSeek Harness `0.1.0-rc.6` 系列组件
- 可用的 DSH Workspace、Session Persistence、Storage、Tools 与 Agent Loop 服务

## 安装

### 从源码构建

```bash
git clone https://github.com/zeng-andrew/dsh-workspace-router.git
cd dsh-workspace-router
npm ci
npm run build
npm pack
```

然后在 DSH 所在环境安装生成的包：

```bash
npm install ./dsh-workspace-router-0.2.0.tgz
```

包内的 `cordis.patch.yml` 会把插件加入 DSH 的 host composition，并发布 `workspaceRouter` 服务。

> 如果后续发布到 npm，可直接改为 `npm install dsh-workspace-router`。

## 配置

默认配置已经可以工作：

```yaml
- insert:
    - id: dsh-workspace-router
      name: dsh-workspace-router
      config:
        assistantProjectId: assistant
        threshold: 0.3
```

| 配置项 | 默认值 | 说明 |
| --- | --- | --- |
| `assistantProjectId` | `assistant` | 保存未归属通用任务的项目 ID |
| `threshold` | `0.3` | 接受 BM25 Fingerprint 匹配的最低分数 |

## 渠道适配器接入

插件对外提供一个稳定的收件人解析接口：

```ts
interface WorkspaceRouter {
  resolveConversation(
    channel: string,
    conversationId: string,
    text: string,
  ): Promise<ConversationTarget | null>
}

interface ConversationTarget {
  projectId: string
  workspaceId: string
  workspacePath: string
  presetId: string
  sessionId: string
}
```

渠道适配器应在投递消息前调用它：

```ts
const router = ctx.get('workspaceRouter')
const text = extractPlainText(message)

const target = await router.resolveConversation(
  channel,
  conversationId,
  text,
)

const handle = target
  ? await resumeOrCreateAgent(ctx, target.sessionId, {
      presetId: target.presetId,
      cwd: target.workspacePath,
    })
  : await resumeOrCreateAgent(ctx, defaultSessionId)

deliverInbound(handle.agent, message)
```

集成时需要遵守三个边界：

- Router 只接收纯文本，不依赖任何渠道自己的消息模型。
- Router 返回的是目标描述，不是正在运行的 Agent。
- Router 返回 `null` 时，默认 Session 与最终投递由渠道适配器负责。

## 可用工具

插件会向 DSH 注册以下工具：

| 工具 | 用途 |
| --- | --- |
| `project_list` | 查看 Routing Profile、状态与冷启动画像 |
| `project_register` | 可选地设置 Alias、Routing Seed 与 Preset，或重新纳管已移除的 Workspace |
| `project_update` | 更新项目的路由元数据 |
| `project_archive` / `project_restore` | 暂停或恢复自动路由 |
| `project_remove` | 移除 Routing Profile；可选同时删除 Workspace 注册 |
| `project_route` | 测试一条消息的路由结果与候选分数 |
| `project_open` / `project_release` | 显式建立或释放 Conversation Focus |
| `project_focus` | 查询当前 Focus |
| `task_record` / `task_list` / `task_query` | 记录、列出与检索任务历史 |
| `artifact_publish` / `artifact_resolve` | 发布与解析跨项目产物引用 |
| `project_suggest` | 从 Assistant 处理的未归属任务中发现候选项目 |
| `project_invoke` | 在目标项目中启动后台 Agent 完成子任务 |

正常工作流不要求手动调用 `project_register`：Workspace 一经创建就会自动进入路由体系。该工具主要用于补充明确的别名、领域关键词或 Preset。

## Workspace 状态

| 状态 | 参与路由 | Workspace / Session / 文件 |
| --- | :---: | --- |
| `active` | 是 | 保留 |
| `archived` | 否 | 保留，可随时恢复 |
| `inactive` | 否 | 对应 Workspace 已不存在；重新出现后可恢复 |

`project_remove` 默认只移除并标记该 Routing Profile，不删除真实 Workspace，也不会在下次同步时立即自动纳管。显式调用 `project_register` 可以重新纳管。

## Artifact URI

跨项目产物使用带类型段的 URI，避免 Task ID 与普通路径混淆：

```text
art://<workspace>/t/<taskId>/<path>   # Task 产物
art://<workspace>/f/<path>            # Workspace 文件
```

示例：

```text
art://article/t/task123/brief
art://image/f/templates/header.md
```

## 开发

```bash
npm ci
npm run typecheck
npm test
npm run build
```

项目使用 TypeScript 与 Vitest。核心领域层保持存储无关，`MemoryProjectStore` 用于测试和嵌入场景；DSH Host 插件通过 Storage KV 保存 Routing Profile、Focus 与 Artifact 元数据。

## 项目结构

```text
src/
├── host/                 DSH / Cordis 插件入口与工具注册
├── project/              Workspace 项目注册与发现
├── focus/                Conversation Focus 管理
├── routing/              Alias、Tokenizer、BM25 与 Fingerprint
├── task/                 任务记录与查询
├── artifact/             art:// 引用发布与解析
├── formation/            候选项目发现
├── storage/              存储抽象与内存实现
├── types.ts              领域类型
└── index.ts              核心领域层公共 API
```

## 设计原则

- Workspace Registry 是 Workspace 是否存在的唯一事实来源。
- Focus 连续性优先于每条消息的模糊重新匹配。
- 显式意图优先于统计评分。
- Router 决策，Channel 投递，Agent Loop 执行。
- Routing Profile 只保存 Workspace 之外的附加路由信息。

## License

MIT
