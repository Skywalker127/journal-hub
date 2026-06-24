# -*- coding: utf-8 -*-
"""
期刊导航 & 话题趋势 — Streamlit 版
原静态站 (index.html + app.js) 的功能移植：
  - 四刊总览卡片（含主页 / Volume 列表链接）
  - 近三年话题趋势热力图
  - 学科领域走向条形图
  - 高产单位 Top 条形图
  - 分期列表 → 该期侧重话题 + 文章导览（作者单位 / highlights / 摘要 / 链接）
数据来源：data/data.json（由 fetch_openalex.py 生成）。
"""
import json
import os
import urllib.parse
import urllib.request

import altair as alt
import pandas as pd
import streamlit as st

HERE = os.path.dirname(os.path.abspath(__file__))
DATA_PATH = os.path.join(HERE, "data", "data.json")

st.set_page_config(page_title="期刊导航 · 话题趋势", page_icon="📚", layout="wide")


# ---------------------------------------------------------------- data ----
@st.cache_data(show_spinner=False)
def load_data():
    with open(DATA_PATH, encoding="utf-8") as f:
        return json.load(f)


@st.cache_data(show_spinner="正在翻译…")
def translate(text: str) -> str:
    """英→中翻译，沿用原站的免费 API（lingva → mymemory 兜底）。"""
    if not text or not text.strip():
        return text

    def chunks(s, n=450):
        out = []
        while s:
            if len(s) <= n:
                out.append(s)
                break
            slice_ = s[:n]
            dot = slice_.rfind(". ")
            at = dot + 1 if dot > n * 0.5 else n
            out.append(s[:at])
            s = s[at:].strip()
        return out

    def one(chunk):
        q = urllib.parse.quote(chunk)
        try:
            with urllib.request.urlopen(
                f"https://lingva.ml/api/v1/en/zh/{q}", timeout=10
            ) as r:
                d = json.load(r)
                if d.get("translation"):
                    return d["translation"]
        except Exception:
            pass
        try:
            with urllib.request.urlopen(
                f"https://api.mymemory.translated.net/get?q={q}&langpair=en|zh",
                timeout=10,
            ) as r:
                d = json.load(r)
                if d.get("responseStatus") == 200:
                    return d["responseData"]["translatedText"]
        except Exception:
            pass
        return chunk

    return " ".join(one(c) for c in chunks(text))


# --------------------------------------------------------------- charts ----
def topic_heatmap(j):
    years = j.get("years", [])
    trend = j.get("topic_trend", {})
    totals = {}
    for y in years:
        for name, n in trend.get(y, []):
            totals[name] = totals.get(name, 0) + n
    topics = sorted(totals, key=lambda t: -totals[t])[:14]
    if not topics:
        st.info("暂无话题数据。")
        return
    rows = []
    for t in topics:
        for y in years:
            n = next((c for name, c in trend.get(y, []) if name == t), 0)
            rows.append({"话题": t, "年份": y, "数量": n})
    df = pd.DataFrame(rows)
    chart = (
        alt.Chart(df)
        .mark_rect()
        .encode(
            x=alt.X("年份:O", title=None),
            y=alt.Y("话题:N", sort=topics, title=None),
            color=alt.Color("数量:Q", scale=alt.Scale(scheme="blues"), legend=None),
            tooltip=["话题", "年份", "数量"],
        )
        .properties(height=28 * len(topics))
    )
    text = chart.mark_text(baseline="middle").encode(
        text=alt.condition(alt.datum.数量 > 0, "数量:Q", alt.value("")),
        color=alt.condition(
            alt.datum.数量 > df["数量"].max() * 0.55,
            alt.value("white"),
            alt.value("#1c2128"),
        ),
    )
    st.altair_chart(chart + text, use_container_width=True)


def hbars(pairs, color, limit=None):
    if not pairs:
        st.info("暂无数据。")
        return
    if limit:
        pairs = pairs[:limit]
    df = pd.DataFrame(pairs, columns=["标签", "数量"])
    order = df["标签"].tolist()
    chart = (
        alt.Chart(df)
        .mark_bar(color=color)
        .encode(
            x=alt.X("数量:Q", title=None),
            y=alt.Y("标签:N", sort=order, title=None),
            tooltip=["标签", "数量"],
        )
        .properties(height=max(120, 26 * len(df)))
    )
    st.altair_chart(chart, use_container_width=True)


def field_trend(j):
    years = j.get("years", [])
    ft = j.get("field_trend", {})
    totals = {}
    for y in years:
        for name, n in ft.get(y, []):
            totals[name] = totals.get(name, 0) + n
    pairs = sorted(totals.items(), key=lambda kv: -kv[1])[:8]
    hbars(pairs, "#6f42c1")


# -------------------------------------------------------------- article ----
def render_article(a, do_translate):
    title = a.get("title", "Untitled")
    url = a.get("url")
    shown_title = translate(title) if do_translate else title
    if url:
        st.markdown(f"**[{shown_title}]({url})**")
    else:
        st.markdown(f"**{shown_title}**")

    meta = str(a.get("year", ""))
    if a.get("topic"):
        meta += f" · {a['topic']}"
    st.caption(meta)

    # 作者单位
    inst_map = {}
    for x in a.get("authors", []):
        inst = x.get("inst") or "Unknown Inst"
        inst_map.setdefault(inst, []).append(x.get("name", ""))
    if inst_map:
        st.markdown("单位：" + " · ".join(f"`{n}`" for n in inst_map))
        with st.expander("查看作者"):
            for n, names in inst_map.items():
                st.markdown(f"**{n}**：{', '.join(names)}")

    # highlights
    if a.get("highlights"):
        hls = a["highlights"]
        if do_translate:
            hls = [translate(h) for h in hls]
        st.markdown("\n".join(f"- {h}" for h in hls))

    # 摘要
    if a.get("abstract"):
        with st.expander("展开摘要"):
            st.write(translate(a["abstract"]) if do_translate else a["abstract"])


# ------------------------------------------------------ live full issue ----
@st.cache_data(show_spinner="正在从 OpenAlex 拉取全期…")
def fetch_full_issue(issn, unit_id):
    parts = unit_id.split("/")
    volume = parts[0]
    issue = parts[1] if len(parts) > 1 else None
    filt = f"primary_location.source.issn:{issn},biblio.volume:{volume}"
    if issue:
        filt += f",biblio.issue:{issue}"
    results, page = [], 1
    while True:
        u = (
            "https://api.openalex.org/works?filter="
            + urllib.parse.quote(filt)
            + f"&page={page}&per_page=100"
        )
        with urllib.request.urlopen(u, timeout=20) as r:
            j = json.load(r)
        batch = j.get("results", [])
        results.extend(batch)
        total = j.get("meta", {}).get("count", 0)
        if len(results) >= total or len(batch) < 100:
            break
        page += 1
    return results


def reconstruct_abstract(inv):
    if not inv:
        return ""
    pairs = []
    for word, positions in inv.items():
        for p in positions:
            pairs.append((p, word))
    pairs.sort()
    return " ".join(w for _, w in pairs)


def simple_inst(a):
    insts = a.get("institutions") or []
    if insts and insts[0].get("display_name"):
        return insts[0]["display_name"]
    raw = a.get("raw_affiliation_strings") or []
    if raw:
        parts = [p.strip() for p in raw[0].split(",")]
        keys = ("univ", "institut", "laborat", "academy", "college", "center",
                "centre", "school")
        for p in parts:
            if any(k in p.lower() for k in keys):
                return p
        return parts[-2] if len(parts) >= 2 else parts[-1]
    return ""


# ----------------------------------------------------------------- views ----
def overview(data):
    st.title("四期刊导航 & 话题趋势")
    st.caption(
        f"数据范围 {data['year_range']} · 生成于 {data['generated']} · "
        "话题来自 OpenAlex 基于标题/摘要的分类"
    )
    cols = st.columns(len(data["journals"]))
    for col, j in zip(cols, data["journals"]):
        m = j["meta"]
        with col:
            st.markdown(
                f"<h3 style='color:{m['color']}'>{m['name']}</h3>",
                unsafe_allow_html=True,
            )
            st.caption(f"ISSN {m['issn']}")
            st.metric("收录文章（近三年）", j.get("n_total", 0))
            st.write(f"期数 / 卷数：**{j.get('n_units', 0)} / {j.get('n_volumes', 0)}**")
            st.write("年份：" + " ".join(f"`{y}`" for y in j.get("years", [])))
            st.link_button("期刊主页 ↗", m["home"])
            st.link_button("Volume 列表 ↗", m["volumes_url"])
            if st.button("查看详情 →", key=f"open_{m['key']}", type="primary",
                         use_container_width=True):
                st.session_state.journal = m["key"]
                st.rerun()
    st.divider()
    st.caption(data["source"])


def detail(data, key):
    j = next((x for x in data["journals"] if x["meta"]["key"] == key), None)
    if not j:
        st.session_state.journal = None
        st.rerun()
    m = j["meta"]
    unit_word = "卷" if m["unit_mode"] == "volume" else "期"

    if st.button("← 返回四刊总览"):
        st.session_state.journal = None
        st.rerun()

    st.markdown(f"<h2 style='color:{m['color']}'>{m['name']}</h2>",
                unsafe_allow_html=True)
    st.caption(
        f"ISSN {m['issn']} · 近三年 {j.get('n_total', 0)} 篇 · "
        f"{j.get('n_units', 0)} {unit_word} / {j.get('n_volumes', 0)} 卷"
    )
    c1, c2 = st.columns(2)
    c1.link_button("期刊主页 ↗", m["home"])
    c2.link_button("Volume 列表 ↗", m["volumes_url"])

    st.subheader("近三年话题趋势（越深越集中）")
    topic_heatmap(j)

    col_a, col_b = st.columns(2)
    with col_a:
        st.subheader("学科领域走向")
        field_trend(j)
    with col_b:
        st.subheader("高产单位 Top")
        hbars(j.get("top_institutions", []), m["color"], limit=15)

    st.subheader(f"分{unit_word}列表（新→旧）")
    units = j.get("units", [])
    if not units:
        st.info("无数据")
        return
    labels = [f"{u['id']} · {u['label']}（{u['n']} 篇）" for u in units]
    idx = st.selectbox(
        f"选择一个{unit_word}", range(len(units)),
        format_func=lambda i: labels[i],
    )
    u = units[idx]

    do_translate = st.toggle("翻译为中文（标题/摘要/highlights）", key=f"tr_{u['id']}")

    st.markdown(
        f"**{u['label']}** · {u.get('year', '')} · {u['n']} 篇　"
        f"[打开该{unit_word} ↗]({u['url']})"
    )
    if u.get("top_topics"):
        st.markdown("侧重话题：" + " ".join(
            f"`{name} · {n}`" for name, n in u["top_topics"]))

    st.markdown("#### 文章导览")
    for a in u.get("samples", []):
        with st.container(border=True):
            render_article(a, do_translate)

    # 全期（实时 OpenAlex）
    with st.expander(f"展开看全期（共 {u['n']} 篇，实时从 OpenAlex 拉取）"):
        if st.button("加载全期", key=f"full_{u['id']}"):
            try:
                arts = fetch_full_issue(m["issn"], u["id"])
            except Exception as e:
                st.error(f"加载失败：{e}")
                arts = []
            for i, art in enumerate(arts, 1):
                with st.container(border=True):
                    title = art.get("title") or "Untitled"
                    url = art.get("doi") or art.get("id") or ""
                    st.markdown(f"[{i}] **[{title}]({url})**" if url
                                else f"[{i}] **{title}**")
                    topic = (art.get("primary_topic") or {}).get("display_name", "")
                    st.caption(f"{art.get('publication_year','')} · {topic}".strip(" ·"))
                    inst_map = {}
                    for au in (art.get("authorships") or [])[:8]:
                        nm = (au.get("author") or {}).get("display_name")
                        if nm:
                            inst_map.setdefault(simple_inst(au) or "Unknown Inst",
                                                []).append(nm)
                    if inst_map:
                        st.markdown("单位：" + " · ".join(f"`{n}`" for n in inst_map))
                    abs = reconstruct_abstract(art.get("abstract_inverted_index"))
                    if abs:
                        with st.expander("摘要"):
                            st.write(abs)


# ------------------------------------------------------------------ main ----
def main():
    data = load_data()
    if "journal" not in st.session_state:
        st.session_state.journal = None
    if st.session_state.journal:
        detail(data, st.session_state.journal)
    else:
        overview(data)


if __name__ == "__main__":
    main()
