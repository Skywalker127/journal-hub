# 期刊导航 & 话题趋势 (journal-hub)

一个本地静态网站，帮你快速跳转到四本期刊并分析其近三年话题趋势。

## 打开方式
**双击 `index.html`** 即可（无需启动服务器；数据已打包进 `data/data.js`）。
如浏览器对本地脚本有限制，可在本目录运行 `python3 -m http.server` 后访问
`http://localhost:8000`。

## 覆盖期刊
- Environmental Science & Technology (EST)
- Water Research
- Nature Climate Change
- Nature Sustainability

## 功能
- **四刊卡片**：一键跳官网主页 / Volume 列表页。
- **近三年话题趋势热力图**：话题 × 年份，颜色越深=该年越集中。
- **学科领域走向**：更宏观的 field 级趋势条形图。
- **高产单位 Top**：作者所属机构出现次数排名（=简化单位）。
- **Volume 列表**：点任一卷 → 该卷侧重话题 + 代表文章（含作者简化单位）+ 一键打开该卷页面。

## 数据来源与口径
- 数据来自 **OpenAlex** 公开 API（`api.openalex.org`，免 key）。
- "话题"用 OpenAlex 自带的 **topic 分类**（基于标题/摘要/参考文献），即以公开
  标题+摘要为主，无需自建 NLP。
- "作者简化单位"取每位作者的第一所机构 display_name（缺失时从原始 affiliation
  字符串里粗取机构段）。
- 时间范围：2023–2026（近三年+今年至今）。

## 重新抓取数据
```
python3 fetch_openalex.py            # 写 data/data.json
# 然后把 json 包成 data.js：
python3 -c "import json;d=json.load(open('data/data.json',encoding='utf-8'));open('data/data.js','w',encoding='utf-8').write('window.DATA='+json.dumps(d,ensure_ascii=False)+';')"
```

## 可调/待定（如需调整告诉 manager）
- 年份范围（当前 2023–2026）。
- 话题口径（当前用 OpenAlex topic；也可改成对标题关键词自建词频）。
- 是否加"话题共现网络图"（当前用热力图+条形图，更易读；网络图可作为增强项）。
