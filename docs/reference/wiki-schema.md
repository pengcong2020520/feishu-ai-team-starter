# Wiki 协议与检索

`manifest.json` 可增加以下字段，旧包不需要迁移。`knowledge/reader.md` 同时加入 `files`。

```json
{
  "knowledge": {
    "format": "wiki/1",
    "pages": [{
      "id": "reader",
      "title": "读者与写作约定",
      "summary": "目标读者、篇幅及标题规则",
      "path": "knowledge/reader.md",
      "tags": ["读者", "写作"],
      "sources": ["作者确认的编辑约定，2026-11-28"],
      "status": "confirmed",
      "links": []
    }]
  }
}
```

页面使用 Markdown，每页不超过32,000字符，每包最多200页。`links` 引用同包的页面 ID；目录不允许夹带未声明页面。`status` 为 `proposed`、`confirmed` 或 `superseded`，缺省为 `proposed`；它只描述知识状态，不能替代 workflow 的人工确认。拾光包将已确认词典用于硬拦截的条件见[团队包标准](team-pack-spec.md)。

新角色自动获得 `knowledge.lookup`，不必改 Skill 或 workflow。它只能读取项目锁定的团队知识、本项目知识及本项目协作记忆。正式工作模式下，具有写权限的角色还可用 `knowledge.remember` 保存待确认协作笔记；聊天、规划、走查和审核保持只读。

检索采用本地关键词与中文双字匹配，不依赖向量服务或额外付费 API。先返回相关短片段，再按页读取；长正文和旧版本均可分页读完。它不是语义搜索：未命中时需要换关键词，或查原始讨论，不能把未命中解释成“从未讨论”。


日常维护见[Wiki 使用指南](../guides/wiki-and-memory.md)。
