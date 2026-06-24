#!/usr/bin/env python3
"""Fetch journal metadata from the public OpenAlex API and aggregate it
into one data.json for the static journal-hub site.

Granularity note: a "volume" means different things per journal — for EST
and the Nature titles a volume is a whole YEAR (~2000 / ~300 papers), while
for Water Research a volume is a single issue (~50-200).  To keep the
per-unit view consistent and readable we aggregate at the ISSUE level
(volume+issue) for the year-as-volume journals, and keep volume-level for
Water Research (already issue-grained).  Units with <5 papers are dropped
as noise (e.g. a single mis-tagged record).

No API key needed.  Topics come from OpenAlex's title/abstract/reference
based classification; affiliations from authorships.institutions.

Output: data/data.json  consumed by index.html / app.js
"""
from __future__ import annotations

import json
import re
import sys
import time
import urllib.parse
import urllib.request
from collections import Counter, defaultdict
from pathlib import Path

MAILTO = "journal-hub@example.com"
YEAR_FROM = "2023-01-01"
YEAR_TO = "2026-12-31"
PER_PAGE = 200
MAX_PAGES = 60
SAMPLE_PER_UNIT = 6
MIN_UNIT_N = 5            # drop units smaller than this (noise / mis-tags)
OUT = Path(__file__).parent / "data" / "data.json"

JOURNALS = [
    {
        "key": "est", "name": "Environmental Science & Technology", "abbr": "EST",
        "issn": "0013-936X", "color": "#2e7d32",
        "home": "https://pubs.acs.org/journal/esthag",
        "volumes_url": "https://pubs.acs.org/loi/esthag",
        "unit_mode": "issue",
        "url_issue": "https://pubs.acs.org/toc/esthag/{vol}/{iss}",
        "url_vol": "https://pubs.acs.org/toc/esthag/{vol}",
    },
    {
        "key": "watres", "name": "Water Research", "abbr": "Water Research",
        "issn": "0043-1354", "color": "#1565c0",
        "home": "https://www.sciencedirect.com/journal/water-research",
        "volumes_url": "https://www.sciencedirect.com/journal/water-research/issues",
        "unit_mode": "volume",
        "url_issue": "https://www.sciencedirect.com/journal/water-research/vol/{vol}/suppl/C",
        "url_vol": "https://www.sciencedirect.com/journal/water-research/vol/{vol}/suppl/C",
    },
    {
        "key": "nclimate", "name": "Nature Climate Change", "abbr": "Nat. Climate Change",
        "issn": "1758-678X", "color": "#c62828",
        "home": "https://www.nature.com/nclimate/",
        "volumes_url": "https://www.nature.com/nclimate/volumes",
        "unit_mode": "issue",
        "url_issue": "https://www.nature.com/nclimate/volumes/{vol}/issues/{iss}",
        "url_vol": "https://www.nature.com/nclimate/volumes/{vol}",
    },
    {
        "key": "natsustain", "name": "Nature Sustainability", "abbr": "Nat. Sustainability",
        "issn": "2398-9629", "color": "#00838f",
        "home": "https://www.nature.com/natsustain/",
        "volumes_url": "https://www.nature.com/natsustain/volumes",
        "unit_mode": "issue",
        "url_issue": "https://www.nature.com/natsustain/volumes/{vol}/issues/{iss}",
        "url_vol": "https://www.nature.com/natsustain/volumes/{vol}",
    },
]

SELECT = "id,doi,ids,title,publication_year,biblio,primary_topic,authorships,abstract_inverted_index,locations"


def fetch_epmc_data(doi: str) -> dict:
    """Search DOI in Europe PMC and extract highlights from XML."""
    result = {"highlights": []}
    if not doi: return result
    # 1. Search to get PMCID
    params = {"query": f'DOI:"{doi}"', "format": "json", "resultType": "lite"}
    search_url = "https://www.ebi.ac.uk/europepmc/webservices/rest/search?" + urllib.parse.urlencode(params)
    pmcid = None
    try:
        req = urllib.request.Request(search_url, headers={"User-Agent": "Mozilla/5.0"})
        with urllib.request.urlopen(req, timeout=10) as r:
            data = json.loads(r.read().decode("utf-8"))
            results = data.get("resultList", {}).get("result", [])
            if results:
                pmcid = results[0].get("pmcid")
    except Exception as e:
        print(f"    Search failed for {doi}: {e}", file=sys.stderr)
    
    if not pmcid: return result
    
    # 2. Fetch fullTextXML
    xml_url = f"https://www.ebi.ac.uk/europepmc/webservices/rest/{pmcid}/fullTextXML"
    try:
        req = urllib.request.Request(xml_url, headers={"User-Agent": "Mozilla/5.0"})
        with urllib.request.urlopen(req, timeout=15) as r:
            xml = r.read().decode("utf-8")
            
            # Find highlights
            highlights = []
            abstracts = re.findall(r'<abstract([^>]*)>(.*?)</abstract>', xml, re.DOTALL | re.IGNORECASE)
            
            # First try author-highlights
            for attr, content in abstracts:
                if "author-highlights" in attr.lower():
                    # Extract list items or paragraphs
                    items = re.findall(r'<p[^>]*>(.*?)</p>', content, re.DOTALL | re.IGNORECASE)
                    highlights.extend([re.sub(r'<[^>]+>', '', i).strip() for i in items])
                    break
            
            # Fallback to web-summary if empty
            if not highlights:
                for attr, content in abstracts:
                    if "web-summary" in attr.lower():
                        items = re.findall(r'<p[^>]*>(.*?)</p>', content, re.DOTALL | re.IGNORECASE)
                        highlights.extend([re.sub(r'<[^>]+>', '', i).strip() for i in items])
                        break
                        
            result["highlights"] = [h for h in highlights if h]
    except Exception as e:
        print(f"    XML fetch failed for {pmcid}: {e}", file=sys.stderr)
        
    return result
    query = f'DOI:"{doi}"' if doi else f'PMCID:"{pmcid}"'
    params = {"query": query, "format": "json", "resultType": "lite"}
    url = "https://www.ebi.ac.uk/europepmc/webservices/rest/search?" + urllib.parse.urlencode(params)
    try:
        req = urllib.request.Request(url, headers={"User-Agent": "journal-hub (journal-hub@example.com)"})
        with urllib.request.urlopen(req, timeout=10) as r:
            data = json.loads(r.read().decode("utf-8"))
            results = data.get("resultList", {}).get("result", [])
            if not results: return ""
            res = results[0]
            actual_pmcid = res.get("pmcid")
            if not actual_pmcid: return ""
            fig_url = f"https://www.ebi.ac.uk/europepmc/webservices/rest/{actual_pmcid}/figures"
            with urllib.request.urlopen(fig_url, timeout=10) as fr:
                fig_data = json.loads(fr.read().decode("utf-8"))
                for fig in fig_data.get("fig", []):
                    if fig.get("figType") == "graphical-abstract" or "abs" in fig.get("id", "").lower():
                        return f"https://europepmc.org/articles/{actual_pmcid}/bin/{fig.get('id')}.jpg"
                if fig_data.get("fig"):
                    return f"https://europepmc.org/articles/{actual_pmcid}/bin/{fig_data['fig'][0].get('id')}.jpg"
    except Exception:
        pass
    return ""

def reconstruct_abstract(inverted_index: dict | None) -> str:
    if not inverted_index:
        return ""
    word_index = []
    for word, positions in inverted_index.items():
        for pos in positions:
            word_index.append((pos, word))
    word_index.sort()
    return " ".join(word for pos, word in word_index)



def fetch_page(issn: str, cursor: str) -> dict:
    flt = (f"primary_location.source.issn:{issn},"
           f"from_publication_date:{YEAR_FROM},to_publication_date:{YEAR_TO}")
    params = {"filter": flt, "select": SELECT, "per-page": str(PER_PAGE),
              "cursor": cursor, "mailto": MAILTO}
    url = "https://api.openalex.org/works?" + urllib.parse.urlencode(params)
    for attempt in range(4):
        try:
            req = urllib.request.Request(url, headers={"User-Agent": f"journal-hub ({MAILTO})"})
            with urllib.request.urlopen(req, timeout=40) as r:
                return json.loads(r.read().decode("utf-8"))
        except Exception:  # noqa: BLE001
            if attempt == 3:
                raise
            time.sleep(2 * (attempt + 1))
    return {}


def simple_inst(authorship: dict) -> str:
    insts = authorship.get("institutions") or []
    if insts and insts[0].get("display_name"):
        return insts[0]["display_name"]
    raw = authorship.get("raw_affiliation_strings") or []
    if raw:
        parts = [p.strip() for p in raw[0].split(",")]
        for p in parts:
            low = p.lower()
            if any(k in low for k in ("univ", "institut", "laborat", "academy",
                                      "college", "center", "centre", "school")):
                return p
        return parts[-2] if len(parts) >= 2 else parts[-1]
    return ""


def unit_for(j: dict, vol, iss):
    """Return (uid, label, url) or None if no volume."""
    if not vol:
        return None
    vol = str(vol)
    if j["unit_mode"] == "issue" and iss:
        iss = str(iss)
        return (f"{vol}/{iss}", f"卷{vol}·期{iss}",
                j["url_issue"].format(vol=vol, iss=iss))
    if j["unit_mode"] == "issue":   # year-as-volume journal, missing issue
        return (f"{vol}/_", f"卷{vol}·未编期", j["url_vol"].format(vol=vol))
    return (vol, f"卷{vol}", j["url_vol"].format(vol=vol))


def process_journal(j: dict) -> dict:
    year_topic = defaultdict(Counter)
    field_year = defaultdict(Counter)
    inst_total = Counter()
    units = {}   # uid -> dict(label,url,year,n,topics Counter, samples)
    n_total = 0

    cursor, pages = "*", 0
    while cursor and pages < MAX_PAGES:
        data = fetch_page(j["issn"], cursor)
        items = data.get("results") or []
        if not items:
            break
        for w in items:
            n_total += 1
            yr = w.get("publication_year")
            b = w.get("biblio") or {}
            pt = w.get("primary_topic") or {}
            topic = pt.get("display_name")
            field = (pt.get("field") or {}).get("display_name")
            if yr and topic:
                year_topic[yr][topic] += 1
            if yr and field:
                field_year[yr][field] += 1
            auths = w.get("authorships") or []
            for a in auths:
                inst = simple_inst(a)
                if inst:
                    inst_total[inst] += 1
            u = unit_for(j, b.get("volume"), b.get("issue"))
            if not u:
                continue
            uid, label, url = u
            rec = units.get(uid)
            if rec is None:
                rec = units[uid] = {"label": label, "url": url, "year": yr,
                                    "n": 0, "topics": Counter(), "samples": []}
            rec["n"] += 1
            if topic:
                rec["topics"][topic] += 1
            if yr and not rec["year"]:
                rec["year"] = yr
            if len(rec["samples"]) < SAMPLE_PER_UNIT:
                author_rows = []
                for a in auths[:8]:
                    nm = (a.get("author") or {}).get("display_name")
                    if nm:
                        author_rows.append({"name": nm, "inst": simple_inst(a)})
                doi = w.get("doi")
                if doi and doi.startswith("https://doi.org/"):
                    doi = doi.replace("https://doi.org/", "")
                epmc_data = {"highlights": []}
                if doi:
                    epmc_data = fetch_epmc_data(doi)
                    if epmc_data["highlights"]: print(f"    [found highlights] {doi}", file=sys.stderr)
                    time.sleep(0.1)
                
                link = ""
                if doi:
                    link = f"https://doi.org/{doi}"
                
                rec["samples"].append({"title": w.get("title") or "", "year": yr,
                                       "topic": topic, "authors": author_rows,
                                       "abstract": reconstruct_abstract(w.get("abstract_inverted_index")),
                                       "highlights": epmc_data["highlights"],
                                       "url": link})
        cursor = (data.get("meta") or {}).get("next_cursor")
        pages += 1
        time.sleep(0.2)
        print(f"  {j['key']}: page {pages}, total {n_total}", file=sys.stderr)

    # filter noise + sort units (newest vol/issue first)
    def ukey(uid):
        out = []
        for part in uid.replace("_", "0").split("/"):
            try:
                out.append(float(part))
            except ValueError:
                out.append(0.0)
        return out
    kept = {u: r for u, r in units.items() if r["n"] >= MIN_UNIT_N}
    order = sorted(kept, key=ukey, reverse=True)

    unit_list = []
    for uid in order:
        r = kept[uid]
        unit_list.append({"id": uid, "label": r["label"], "url": r["url"],
                          "year": r["year"], "n": r["n"],
                          "top_topics": r["topics"].most_common(6),
                          "samples": r["samples"]})

    years = sorted(y for y in year_topic if y >= 2023)
    return {
        "meta": {k: j[k] for k in ("key", "name", "abbr", "issn", "home",
                                    "volumes_url", "color", "unit_mode")},
        "n_total": n_total,
        "n_units": len(unit_list),
        "n_volumes": len({u.split("/")[0] for u in kept}),
        "years": [str(y) for y in years],
        "topic_trend": {str(y): year_topic[y].most_common(12) for y in years},
        "field_trend": {str(y): field_year[y].most_common(8) for y in years},
        "top_institutions": inst_total.most_common(20),
        "units": unit_list,
    }


def main() -> int:
    out = {"generated": time.strftime("%Y-%m-%d %H:%M UTC", time.gmtime()),
           "year_range": f"{YEAR_FROM[:4]}–{YEAR_TO[:4]}",
           "source": "OpenAlex (api.openalex.org), public; topics = OpenAlex "
                     "title/abstract/reference based classification. 列表单元为"
                     "『期(issue)』，EST/Nature 按期拆分，Water Research 本即按期。",
           "journals": []}
    for j in JOURNALS:
        print(f"== {j['name']} ==", file=sys.stderr)
        try:
            out["journals"].append(process_journal(j))
        except Exception as e:  # noqa: BLE001
            print(f"  FAILED {j['key']}: {e}", file=sys.stderr)
    OUT.write_text(json.dumps(out, ensure_ascii=False, indent=1), encoding="utf-8")
    for jr in out["journals"]:
        print(f"{jr['meta']['abbr']:24} works={jr['n_total']:5} "
              f"units={jr['n_units']} vols={jr['n_volumes']} "
              f"years={','.join(jr['years'])}")
    print(f"wrote {OUT} ({OUT.stat().st_size//1024} KB)")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
