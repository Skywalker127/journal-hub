/* Journal hub renderer — consumes window.DATA from data/data.js */
(function () {
  var DATA = window.DATA;
  var TRANSLATIONS = {}; // Cache: { "text": "translated_text" }

  async function translate(text, target) {
    if (!text || !text.trim()) return text;
    if (TRANSLATIONS[text]) return TRANSLATIONS[text];

    // Split text into chunks <= 500 chars, ideally at sentence boundaries
    function splitText(str, maxLen) {
      var chunks = [];
      while (str.length > 0) {
        if (str.length <= maxLen) {
          chunks.push(str);
          break;
        }
        var slice = str.substring(0, maxLen);
        var lastDot = slice.lastIndexOf(". ");
        var splitAt = (lastDot > maxLen * 0.5) ? (lastDot + 1) : maxLen;
        chunks.push(str.substring(0, splitAt));
        str = str.substring(splitAt).trim();
      }
      return chunks;
    }

    async function translateChunk(chunk) {
      const sources = [
        () => fetch(`https://lingva.ml/api/v1/en/zh/${encodeURIComponent(chunk)}`).then(r => r.json()).then(d => d.translation),
        () => fetch(`https://api.mymemory.translated.net/get?q=${encodeURIComponent(chunk)}&langpair=en|zh`).then(r => r.json()).then(d => {
          if (d.responseStatus != 200) throw new Error(d.responseDetails);
          return d.responseData.translatedText;
        })
      ];
      for (let source of sources) {
        try {
          const res = await source();
          if (res) return res;
        } catch (e) { console.warn("Chunk translation failed", e); }
      }
      return chunk;
    }

    var chunks = splitText(text, 450); // Use 450 for safety
    var results = [];
    for (var i = 0; i < chunks.length; i++) {
      results.push(await translateChunk(chunks[i]));
    }
    var finalResult = results.join(" ");
    TRANSLATIONS[text] = finalResult;
    return finalResult;
  }

  function simpleInst(authorship) {
    var insts = authorship.institutions || [];
    if (insts.length && insts[0].display_name) {
      return insts[0].display_name;
    }
    var raw = authorship.raw_affiliation_strings || [];
    if (raw.length) {
      var parts = raw[0].split(",").map(function(p) { return p.trim(); });
      for (var i = 0; i < parts.length; i++) {
        var p = parts[i];
        var low = p.toLowerCase();
        if (low.indexOf("univ") !== -1 || low.indexOf("institut") !== -1 ||
            low.indexOf("laborat") !== -1 || low.indexOf("academy") !== -1 ||
            low.indexOf("college") !== -1 || low.indexOf("center") !== -1 ||
            low.indexOf("centre") !== -1 || low.indexOf("school") !== -1) {
          return p;
        }
      }
      return parts.length >= 2 ? parts[parts.length - 2] : parts[parts.length - 1];
    }
    return "";
  }

  function reconstructAbstract(invertedIndex) {
    if (!invertedIndex) return "";
    var wordIndex = [];
    for (var word in invertedIndex) {
      if (invertedIndex.hasOwnProperty(word)) {
        var positions = invertedIndex[word];
        for (var i = 0; i < positions.length; i++) {
          wordIndex.push({ pos: positions[i], word: word });
        }
      }
    }
    wordIndex.sort(function(a, b) { return a.pos - b.pos; });
    return wordIndex.map(function(item) { return item.word; }).join(" ");
  }

  var cards = document.getElementById("cards");
  var detail = document.getElementById("detail");
  var detailBody = document.getElementById("detail-body");

  if (!DATA) {
    document.getElementById("sub").textContent =
      "未找到数据：请先运行 fetch_openalex.py 生成 data/data.js";
    return;
  }

  document.getElementById("sub").textContent =
    "数据范围 " + DATA.year_range + " · 生成于 " + DATA.generated +
    " · 话题来自 OpenAlex 基于标题/摘要的分类";
  document.getElementById("foot").textContent = DATA.source;

  function esc(s) { return (s == null ? "" : String(s)).replace(/[&<>]/g,
    function (c) { return { "&": "&amp;", "<": "&lt;", ">": "&gt;" }[c]; }); }

  function el(html) { var d = document.createElement("div"); d.innerHTML = html.trim(); return d.firstChild; }

  // ---- cards ----
  function renderCards() {
    cards.innerHTML = "";
    DATA.journals.forEach(function (j) {
      var m = j.meta;
      var yrs = (j.years || []).map(function (y) { return '<span class="badge">' + y + '</span>'; }).join("");
      var c = el(
        '<div class="card" style="border-top-color:' + m.color + '">' +
          '<h2 style="color:' + m.color + '">' + esc(m.name) + "</h2>" +
          '<div class="issn">ISSN ' + esc(m.issn) + "</div>" +
          '<div class="stat">收录文章（近三年）: <b>' + (j.n_total || 0) + "</b></div>" +
          '<div class="stat">期数 / 卷数: <b>' + (j.n_units || 0) + " / " + (j.n_volumes || 0) + "</b></div>" +
          '<div class="badges">' + yrs + "</div>" +
          '<div class="links">' +
            '<a class="btn" href="' + m.home + '" target="_blank" rel="noopener">期刊主页 ↗</a>' +
            '<a class="btn ghost" href="' + m.volumes_url + '" target="_blank" rel="noopener">Volume 列表 ↗</a>' +
          "</div>" +
        "</div>");
      c.addEventListener("click", function (e) {
        if (e.target.tagName === "A") return;   // let quick links work
        openJournal(j.meta.key);
      });
      cards.appendChild(c);
    });
  }

  // ---- topic trend heatmap ----
  function heatmap(j) {
    var years = j.years || [];
    var trend = j.topic_trend || {};
    // union of topics, ranked by total count across years
    var totals = {};
    years.forEach(function (y) {
      (trend[y] || []).forEach(function (p) { totals[p[0]] = (totals[p[0]] || 0) + p[1]; });
    });
    var topics = Object.keys(totals).sort(function (a, b) { return totals[b] - totals[a]; }).slice(0, 14);
    if (!topics.length) return "<p>暂无话题数据。</p>";
    var max = 0;
    years.forEach(function (y) { (trend[y] || []).forEach(function (p) { if (p[1] > max) max = p[1]; }); });
    function cell(y, t) {
      var n = 0; (trend[y] || []).forEach(function (p) { if (p[0] === t) n = p[1]; });
      var a = max ? (0.12 + 0.88 * n / max) : 0;
      var bg = n ? "rgba(31,111,235," + a.toFixed(2) + ")" : "#f3f5f7";
      var col = a > 0.55 ? "#fff" : "#1c2128";
      return '<td style="background:' + bg + ';color:' + col + '">' + (n || "") + "</td>";
    }
    var head = "<tr><th>话题（近三年合计降序）</th>" +
      years.map(function (y) { return "<th>" + y + "</th>"; }).join("") + "</tr>";
    var rows = topics.map(function (t) {
      return '<tr><td class="topic" title="' + esc(t) + '">' + esc(t) + "</td>" +
        years.map(function (y) { return cell(y, t); }).join("") + "</tr>";
    }).join("");
    return '<div class="chart-wrapper heat-wrapper"><div class="heat"><table class="heat-t">' + head + rows + '</table></div><div class="resizer"></div></div>';
  }

  function bars(pairs, color) {
    if (!pairs || !pairs.length) return "<p>暂无数据。</p>";
    var max = pairs[0][1] || 1;
    var rowsHtml = pairs.map(function (p) {
      var w = Math.max(1, (100 * p[1] / max)).toFixed(2);
      return '<div class="bar-row">' +
        '<span class="lbl" title="' + esc(p[0]) + '">' + esc(p[0]) + '</span>' +
        '<div class="bar-container"><span class="bar" style="width:' + w + '%;background:' + (color || "#1f6feb") + '"></span></div>' +
        '<span class="n">' + p[1] + '</span></div>';
    }).join("");
    return '<div class="chart-wrapper">' + rowsHtml + '<div class="resizer"></div></div>';
  }

  // ---- per-issue emphasis ----
  function unitBox(u, issn) {
    if (!u) return "";
    var topics = (u.top_topics || []).map(function (p) {
      return '<span class="tag">' + esc(p[0]) + " · " + p[1] + "</span>";
    }).join(" ");

    var arts = (u.samples || []).map(function (a, idx) {
      var instMap = {};
      var insts = [];
      (a.authors || []).forEach(function(x) {
        var inst = x.inst || "Unknown Inst";
        if (!instMap[inst]) {
          instMap[inst] = [];
          insts.push(inst);
        }
        instMap[inst].push(esc(x.name));
      });

      var instSummary = insts.map(function(n) { return '<span class="inst-tag">' + esc(n) + '</span>'; }).join(" ");
      var auDetails = insts.map(function(n) {
        return '<div><small style="color:#8a6d3b">' + esc(n) + ':</small> ' + instMap[n].join(", ") + '</div>';
      }).join("");

      var transBtn = '<button class="small-btn trans-btn" data-idx="' + idx + '">中/En 翻译</button>';
      
      var highlightsHtml = (a.highlights && a.highlights.length) ?
        '<ul class="highlights-list" style="margin: 6px 0; padding-left: 20px; font-size: 12px; color: #24292f; line-height: 1.4; list-style-type: disc;">' +
          a.highlights.map(function(h) {
            return '<li class="hl-item" data-orig="' + esc(h) + '">' + esc(h) + '</li>';
          }).join("") +
        '</ul>' : '';

      var abstractHtml = a.abstract ?
        '<div class="abs-box" style="margin-top:6px">' +
          '<button class="small-btn toggle-btn" data-type="abs" data-idx="' + idx + '">展开摘要 ↓</button>' +
          '<div id="abs-' + idx + '" class="abs-content hidden" style="margin-top:4px; padding:8px; background:#f0f2f5; border-radius:6px; font-size:12px; line-height:1.5; color:#444" data-orig="' + esc(a.abstract) + '">' + esc(a.abstract) + '</div>' +
        '</div>' : '';

      var authorsHtml = insts.length ?
        '<div class="au-box" style="margin-top:4px; font-size:12px">' +
          '<span style="color:#57606a">单位:</span> ' + instSummary +
          ' <button class="small-btn toggle-btn" data-type="au" data-idx="' + idx + '" style="margin-left:4px">查看作者 ↓</button>' +
          '<div id="au-' + idx + '" class="au-details hidden" style="margin-top:4px; border-left:2px solid #ddd; padding-left:8px">' + auDetails + '</div>' +
        '</div>' : '';

      return '<div class="art" data-idx="' + idx + '">' +
        (a.url ? '<a href="' + esc(a.url) + '" target="_blank" rel="noopener" class="t" data-orig="' + esc(a.title) + '" style="display:block; color:#1f6feb; text-decoration:none;">' + esc(a.title) + '</a>' : '<div class="t" data-orig="' + esc(a.title) + '">' + esc(a.title) + '</div>') +
        '<div class="meta">' + (a.year || "") + (a.topic ? " · " + esc(a.topic) : "") + " " + transBtn + "</div>" +
        authorsHtml + highlightsHtml + abstractHtml +
        "</div>";
    }).join("");

    var expandBtnHtml = '<div class="all-articles-section" style="margin-top: 16px; border-top: 1px solid #eaeef2; padding-top: 12px;">' +
      '<button class="btn expand-all-btn" style="width: 100%;" data-issn="' + esc(issn || '') + '" data-vol-id="' + esc(u.id) + '">展开看全期（共 ' + u.n + ' 篇） ↓</button>' +
      '<div class="all-articles-list hidden" style="margin-top: 12px; max-height: 400px; overflow-y: auto; border: 1px solid #eaeef2; border-radius: 8px; padding: 12px; background: #fff;">' +
        '<div class="loading-placeholder" style="text-align: center; color: #57606a; font-size: 13px; padding: 16px 0;">加载中...</div>' +
        '<div class="articles-container"></div>' +
      '</div>' +
    '</div>';

    return '<div class="vbox"><div style="margin-bottom:8px">' +
      "<b>" + esc(u.label) + "</b> · " + (u.year || "") + " · " + u.n + " 篇 " +
      '<a class="btn ghost" style="margin-left:8px" href="' + u.url + '" target="_blank" rel="noopener">打开该期 ↗</a></div>' +
      "<div style='margin:6px 0'>侧重话题: " + (topics || "—") + "</div>" +
      "<div style='margin-top:8px'><b>文章导览</b>" + (arts || "<p>无样本</p>") + "</div>" +
      expandBtnHtml +
      "</div>";
  }

  function renderAllArticles(container, articles) {
    if (!articles || !articles.length) {
      container.innerHTML = '<div style="text-align: center; color: #57606a; font-size: 13px;">无文章数据</div>';
      return;
    }
    container.innerHTML = "";
    
    articles.forEach(function(art, index) {
      var title = art.title || 'Untitled';
      var url = art.doi || art.id || '';
      var year = art.publication_year || '';
      var topic = (art.primary_topic && art.primary_topic.display_name) ? art.primary_topic.display_name : '';
      
      // Parse authors and institutions
      var instMap = {};
      var insts = [];
      if (art.authorships && art.authorships.length) {
        art.authorships.slice(0, 8).forEach(function(a) {
          var nm = a.author ? a.author.display_name : '';
          if (nm) {
            var inst = simpleInst(a) || "Unknown Inst";
            if (!instMap[inst]) {
              instMap[inst] = [];
              insts.push(inst);
            }
            instMap[inst].push(nm);
          }
        });
      }
      
      var instSummary = insts.map(function(n) { return '<span class="inst-tag">' + esc(n) + '</span>'; }).join(" ");
      var auDetails = insts.map(function(n) {
        return '<div><small style="color:#8a6d3b">' + esc(n) + ':</small> ' + instMap[n].join(", ") + '</div>';
      }).join("");
      
      var transBtn = '<button class="small-btn trans-btn" data-idx="all-' + index + '">中/En 翻译</button>';
      
      var abstract = reconstructAbstract(art.abstract_inverted_index);
      
      var abstractHtml = abstract ?
        '<div class="abs-box" style="margin-top:6px">' +
          '<button class="small-btn toggle-btn" data-type="abs" data-idx="all-' + index + '">展开摘要 ↓</button>' +
          '<div id="abs-all-' + index + '" class="abs-content hidden" style="margin-top:4px; padding:8px; background:#f0f2f5; border-radius:6px; font-size:12px; line-height:1.5; color:#444" data-orig="' + esc(abstract) + '">' + esc(abstract) + '</div>' +
        '</div>' : '';

      var authorsHtml = insts.length ?
        '<div class="au-box" style="margin-top:4px; font-size:12px">' +
          '<span style="color:#57606a">单位:</span> ' + instSummary +
          ' <button class="small-btn toggle-btn" data-type="au" data-idx="all-' + index + '" style="margin-left:4px">查看作者 ↓</button>' +
          '<div id="au-all-' + index + '" class="au-details hidden" style="margin-top:4px; border-left:2px solid #ddd; padding-left:8px">' + auDetails + '</div>' +
        '</div>' : '';

      var artElHtml = '<div class="art" data-idx="all-' + index + '" style="padding: 12px 0; border-bottom: 1px dashed #e2e8ee;">' +
        '<div style="font-size: 11px; color: #57606a; margin-bottom: 2px;">[' + (index + 1) + ']</div>' +
        (url ? '<a href="' + esc(url) + '" target="_blank" rel="noopener" class="t" data-orig="' + esc(title) + '" style="display:block; font-weight: 600; color:#1f6feb; text-decoration:none;">' + esc(title) + '</a>' : '<div class="t" data-orig="' + esc(title) + '" style="font-weight: 600;">' + esc(title) + '</div>') +
        '<div class="meta" style="margin-top:4px;">' + (year || "") + (topic ? " · " + esc(topic) : "") + " " + transBtn + '</div>' +
        authorsHtml + abstractHtml +
        '</div>';
        
      var el = document.createElement("div");
      el.innerHTML = artElHtml.trim();
      var artEl = el.firstChild;
      
      // Bind toggle-btn event listeners
      artEl.querySelectorAll(".toggle-btn").forEach(function(btn) {
        btn.addEventListener("click", function() {
          var type = btn.getAttribute("data-type"); // "abs" or "au"
          var idx = btn.getAttribute("data-idx");   // e.g. "all-0"
          var target = artEl.querySelector("#" + type + "-" + idx);
          if (target) {
            var isHidden = target.classList.contains("hidden");
            target.classList.toggle("hidden");
            var label = (type === "abs" ? "摘要" : "作者");
            btn.textContent = isHidden ? (label + " 收起 ↑") : (label + " 展开 ↓");
          }
        });
      });
      
      // Bind trans-btn event listener
      var transBtnEl = artEl.querySelector(".trans-btn");
      if (transBtnEl) {
        transBtnEl.addEventListener("click", async function() {
          var titleEl = artEl.querySelector(".t");
          var absEl = artEl.querySelector(".abs-content");
          
          var isChinese = transBtnEl.getAttribute("data-lang") === "zh";
          
          if (isChinese) {
            titleEl.textContent = titleEl.getAttribute("data-orig");
            if (absEl) absEl.textContent = absEl.getAttribute("data-orig");
            transBtnEl.textContent = "中/En 翻译";
            transBtnEl.setAttribute("data-lang", "en");
          } else {
            transBtnEl.disabled = true;
            transBtnEl.textContent = "正在翻译...";
            
            var titleTrans = await translate(titleEl.getAttribute("data-orig"), "zh");
            titleEl.textContent = titleTrans;
            
            if (absEl) {
              var absTrans = await translate(absEl.getAttribute("data-orig"), "zh");
              absEl.textContent = absTrans;
            }
            
            transBtnEl.textContent = "恢复原文 En";
            transBtnEl.setAttribute("data-lang", "zh");
            transBtnEl.disabled = false;
          }
        });
      }
      
      container.appendChild(artEl);
    });
  }

  function openJournal(key) {
    var j = DATA.journals.filter(function (x) { return x.meta.key === key; })[0];
    if (!j) return;
    var m = j.meta;
    var units = j.units || [];
    var unitChips = units.map(function (u, i) {
      return '<span class="vchip" data-i="' + i + '" title="' + esc(u.label) +
        " · " + u.n + ' 篇">' + esc(u.id) + "</span>";
    }).join("");
    var unitWord = m.unit_mode === "volume" ? "卷" : "期";

    detailBody.innerHTML =
      '<h2 style="color:' + m.color + '">' + esc(m.name) + "</h2>" +
      '<div class="issn">ISSN ' + esc(m.issn) + " · 近三年 " + (j.n_total || 0) + " 篇 · " +
        (j.n_units || 0) + " " + unitWord + " / " + (j.n_volumes || 0) + " 卷</div>" +
      '<div class="qlinks">' +
        '<a class="btn" href="' + m.home + '" target="_blank" rel="noopener">期刊主页 ↗</a>' +
        '<a class="btn ghost" href="' + m.volumes_url + '" target="_blank" rel="noopener">Volume 列表 ↗</a>' +
      "</div>" +
      "<h3>近三年话题趋势（热力图：越深越集中）</h3>" + heatmap(j) +
      "<h3>学科领域走向（更宏观）</h3>" + fieldTrend(j) +
      "<h3>高产单位 Top（作者单位出现次数）</h3>" + bars(j.top_institutions, m.color) +
      "<h3>分" + unitWord + "列表（按" + unitWord + "，新→旧）— 点击查看该" + unitWord + "侧重 + 文章导览</h3>" +
      '<div class="vols">' + (unitChips || "无数据") + "</div>" +
      '<div id="volbox"></div>';

    var box = detailBody.querySelector("#volbox");
    var chips = detailBody.querySelectorAll(".vchip");
    chips.forEach(function (ch) {
      ch.addEventListener("click", function () {
        chips.forEach(function (c) { c.classList.remove("active"); });
        ch.classList.add("active");
        var u = units[+ch.getAttribute("data-i")];
        box.innerHTML = unitBox(u, m.issn);

        // Toggle buttons (Collapse/Expand)
        box.querySelectorAll(".toggle-btn").forEach(function(btn) {
          btn.addEventListener("click", function() {
            var type = btn.getAttribute("data-type");
            var idx = btn.getAttribute("data-idx");
            var target = box.querySelector("#" + type + "-" + idx);
            if (target) {
              var isHidden = target.classList.contains("hidden");
              target.classList.toggle("hidden");
              var label = (type === "abs" ? "摘要" : "作者");
              btn.textContent = isHidden ? (label + " 收起 ↑") : (label + " 展开 ↓");
            }
          });
        });

        // Expand all articles button (T-17)
        var expandBtn = box.querySelector(".expand-all-btn");
        if (expandBtn) {
          var articlesLoaded = false;
          var articlesData = null;
          var listContainer = box.querySelector(".all-articles-list");
          var loader = box.querySelector(".loading-placeholder");
          var articlesContainer = box.querySelector(".articles-container");
          
          expandBtn.addEventListener("click", async function() {
            var isHidden = listContainer.classList.contains("hidden");
            if (isHidden) {
              // Expand
              listContainer.classList.remove("hidden");
              expandBtn.textContent = "收起全期 ↑";
              
              if (!articlesLoaded) {
                loader.style.display = "block";
                articlesContainer.style.display = "none";
                
                try {
                  var parts = u.id.split('/');
                  var volume = parts[0];
                  var issue = parts[1] || null;
                  
                  var filter = 'primary_location.source.issn:' + m.issn + ',biblio.volume:' + volume;
                  if (issue) {
                    filter += ',biblio.issue:' + issue;
                  }
                  
                  // Fetch all pages
                  var allResults = [];
                  var page = 1;
                  var perPage = 100;
                  var hasMore = true;
                  
                  while (hasMore) {
                    var fetchUrl = 'https://api.openalex.org/works?filter=' + encodeURIComponent(filter) + '&page=' + page + '&per_page=' + perPage;
                    var response = await fetch(fetchUrl);
                    if (!response.ok) {
                      throw new Error('HTTP error! status: ' + response.status);
                    }
                    var json = await response.json();
                    if (json.results && json.results.length > 0) {
                      allResults = allResults.concat(json.results);
                    }
                    var totalCount = json.meta ? json.meta.count : 0;
                    if (allResults.length >= totalCount || !json.results || json.results.length < perPage) {
                      hasMore = false;
                    } else {
                      page++;
                    }
                  }
                  
                  articlesData = allResults;
                  renderAllArticles(articlesContainer, articlesData);
                  
                  loader.style.display = "none";
                  articlesContainer.style.display = "block";
                  articlesLoaded = true;
                } catch (err) {
                  console.error(err);
                  loader.style.display = "block";
                  loader.innerHTML = '<div style="color: #cf222e;">加载失败，请重试。<button class="small-btn retry-btn" style="margin-left: 8px;">重试</button></div>';
                  var retryBtn = loader.querySelector(".retry-btn");
                  if (retryBtn) {
                    retryBtn.addEventListener("click", function(e) {
                      e.stopPropagation();
                      articlesLoaded = false;
                      expandBtn.click();
                    });
                  }
                }
              }
            } else {
              // Collapse
              listContainer.classList.add("hidden");
              expandBtn.textContent = "展开看全期（共 " + u.n + " 篇） ↓";
            }
          });
        }

        // Translation buttons
        box.querySelectorAll(".trans-btn").forEach(function(btn) {
          btn.addEventListener("click", async function() {
            var idx = btn.getAttribute("data-idx");
            var art = box.querySelector('.art[data-idx="' + idx + '"]');
            var titleEl = art.querySelector(".t");
            var absEl = art.querySelector(".abs-content");
            var hlItems = art.querySelectorAll(".hl-item");
            
            var isChinese = btn.getAttribute("data-lang") === "zh";
            
            if (isChinese) {
              // Switch back to English
              titleEl.textContent = titleEl.getAttribute("data-orig");
              if (absEl) absEl.textContent = absEl.getAttribute("data-orig");
              hlItems.forEach(function(item) {
                item.textContent = item.getAttribute("data-orig");
              });
              btn.textContent = "中/En 翻译";
              btn.setAttribute("data-lang", "en");
            } else {
              // Switch to Chinese
              btn.disabled = true;
              btn.textContent = "正在翻译...";
              
              var titleTrans = await translate(titleEl.getAttribute("data-orig"), "zh");
              titleEl.textContent = titleTrans;
              
              if (absEl) {
                var absTrans = await translate(absEl.getAttribute("data-orig"), "zh");
                absEl.textContent = absTrans;
              }
              
              for (var i = 0; i < hlItems.length; i++) {
                var item = hlItems[i];
                var hlTrans = await translate(item.getAttribute("data-orig"), "zh");
                item.textContent = hlTrans;
              }
              
              btn.textContent = "恢复原文 En";
              btn.setAttribute("data-lang", "zh");
              btn.disabled = false;
            }
          });
        });
      });
    });
    if (chips.length) chips[0].click();


    // Drag to resize logic for charts
    var wrappers = detailBody.querySelectorAll(".chart-wrapper");
    wrappers.forEach(function(wrap) {
      var resizer = wrap.querySelector(".resizer");
      if (!resizer) return;
      var isHeatmap = wrap.classList.contains("heat-wrapper");
      
      var isResizing = false;
      var startX = 0;
      var startWidth = 0;
      var lbls = [];
      var tableTopics = [];
      
      if (isHeatmap) {
         tableTopics = wrap.querySelectorAll("table.heat-t td.topic, table.heat-t th:first-child");
      } else {
         lbls = wrap.querySelectorAll(".bar-row .lbl");
      }

      function onStart(e) {
        isResizing = true;
        startX = e.type.indexOf("mouse") === 0 ? e.clientX : e.touches[0].clientX;
        if (isHeatmap && tableTopics.length) {
            startWidth = tableTopics[0].offsetWidth;
        } else if (lbls.length) {
            startWidth = lbls[0].offsetWidth;
        }
        document.body.style.cursor = "col-resize";
        e.preventDefault(); // Prevent text selection
      }
      
      function onMove(e) {
        if (!isResizing) return;
        var clientX = e.type.indexOf("mouse") === 0 ? e.clientX : e.touches[0].clientX;
        var dx = clientX - startX;
        var newWidth = Math.max(50, startWidth + dx); // min-width 50px
        
        if (isHeatmap) {
          tableTopics.forEach(function(el) {
             el.style.width = newWidth + "px";
             el.style.minWidth = newWidth + "px";
             el.style.maxWidth = newWidth + "px";
          });
        } else {
          lbls.forEach(function(el) {
             el.style.width = newWidth + "px";
             el.style.minWidth = newWidth + "px";
             el.style.maxWidth = "none";
          });
        }
        // Sync resizer visual position if we want, but simpler to keep it flex or absolute relative to the width.
        // Actually, the resizer is absolute. We need to update its left position.
        resizer.style.left = newWidth + "px";
      }
      
      function onEnd() {
        isResizing = false;
        document.body.style.cursor = "";
      }
      
      resizer.addEventListener("mousedown", onStart);
      resizer.addEventListener("touchstart", onStart, {passive: false});
      
      document.addEventListener("mousemove", onMove);
      document.addEventListener("touchmove", onMove, {passive: false});
      
      document.addEventListener("mouseup", onEnd);
      document.addEventListener("touchend", onEnd);
      
      // Init resizer position
      setTimeout(function() {
          var initW = 0;
          if (isHeatmap && tableTopics.length) initW = tableTopics[0].offsetWidth;
          else if (lbls.length) initW = lbls[0].offsetWidth;
          if (initW) resizer.style.left = initW + "px";
      }, 50);
    });
    cards.classList.add("hidden");
    detail.classList.remove("hidden");
    window.scrollTo(0, 0);
  }

  function fieldTrend(j) {
    var years = j.years || [];
    var ft = j.field_trend || {};
    var totals = {};
    years.forEach(function (y) { (ft[y] || []).forEach(function (p) { totals[p[0]] = (totals[p[0]] || 0) + p[1]; }); });
    var fields = Object.keys(totals).sort(function (a, b) { return totals[b] - totals[a]; }).slice(0, 8);
    if (!fields.length) return "<p>暂无数据。</p>";
    var pairs = fields.map(function (f) { return [f, totals[f]]; });
    return bars(pairs, "#6f42c1");
  }

  document.getElementById("back").addEventListener("click", function () {
    detail.classList.add("hidden");
    cards.classList.remove("hidden");
  });

  renderCards();
})();
