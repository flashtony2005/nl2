//! 内容发布流水线：非结构化素材 → 结构化字段候选。
//!
//! 这一段**只做搬运和格式化，不做创意判断**。它把 Word/网页/纯文本里的
//! 「标题：xxx」「价格：120元」「- 规格一」搬进 field_def 声明的字段，
//! 并给出置信度与原文证据，由人在界面上确认后才调用现有的 store::upsert。
//!
//! 零新依赖：HTML 用状态机剥离，模式匹配用手写扫描，不引 regex/zip/scraper。
//! Word(.docx) 由 `scripts/pipeline_extract.py` 预处理成纯文本后粘贴进来。

use axum::{
    extract::State,
    http::StatusCode,
    response::{IntoResponse, Response},
    Json,
};
use sea_orm::Value as SqlValue;
use serde_json::{json, Value};

use crate::cmsdb::CmsDb;
use super::schema::FieldDef;

fn arg(s: &str) -> SqlValue {
    SqlValue::String(Some(s.to_string()))
}

fn s(v: &Value, k: &str) -> String {
    v.get(k).and_then(Value::as_str).unwrap_or("").trim().to_string()
}

pub async fn extract(State(db): State<CmsDb>, Json(body): Json<Value>) -> Response {
    let kind = s(&body, "kind");
    if kind.is_empty() {
        return err(StatusCode::BAD_REQUEST, "kind 必填");
    }
    let source = {
        let x = s(&body, "source");
        if x.is_empty() { "text".to_string() } else { x }
    };
    let raw = body.get("text").and_then(Value::as_str).unwrap_or("");
    if raw.trim().is_empty() {
        return err(StatusCode::BAD_REQUEST, "text 不能为空");
    }

    let defs = match super::schema::try_all(&db, Some(&kind)).await {
        Ok(d) => d,
        Err(e) => return err(StatusCode::INTERNAL_SERVER_ERROR, &e.to_string()),
    };
    let meta = db
        .query_one(
            "SELECT label FROM content_types WHERE tenant_id = ? AND kind = ? LIMIT 1",
            vec![arg("t_demo"), arg(&kind)],
        )
        .await
        .ok()
        .flatten()
        .and_then(|r| r.try_get::<String>("", "label").ok())
        .unwrap_or_else(|| kind.clone());

    let text = if source == "html" { plain(raw) } else { raw.to_string() };
    let lines: Vec<String> = text
        .lines()
        .map(|l| l.trim().trim_matches('\u{feff}').to_string())
        .filter(|l| !l.is_empty())
        .collect();

    let (candidates, used) = match_fields(&defs, &lines);
    let leftover: Vec<String> = lines
        .iter()
        .enumerate()
        .filter(|(i, _)| !used[*i])
        .map(|(_, l)| l.clone())
        .collect();

    let matched = candidates.iter()
        .filter(|c| c.get("confidence").and_then(Value::as_f64).unwrap_or(0.0) > 0.0)
        .count();
    ok(json!({
        "kind": kind,
        "label": meta,
        "source": source,
        "candidates": candidates,
        "leftover": leftover,
        "stats": {
            "lines": lines.len(),
            "chars": text.chars().count(),
            "matched": matched,
            "total": candidates.len(),
        }
    }))
}

// ── 文本清洗 ──────────────────────────────────────────────────────

fn drop_blocks(mut s: String, tag: &str) -> String {
    loop {
        let lower = s.to_lowercase();
        let open = format!("<{tag}");
        let close = format!("</{tag}>");
        let Some(start) = lower.find(&open) else { break };
        let Some(rel) = lower[start..].find(&close) else { break };
        let end = start + rel + close.len();
        s.replace_range(start..end, " ");
    }
    s
}

fn entities(s: &str) -> String {
    s.replace("&nbsp;", " ")
        .replace("&amp;", "&")
        .replace("&lt;", "<")
        .replace("&gt;", ">")
        .replace("&quot;", "\"")
        .replace("&#39;", "'")
        .replace("&mdash;", "—")
        .replace("&middot;", "·")
}

/// HTML → 纯文本。块级标签转换行，行内标签直接丢。
pub fn plain(raw: &str) -> String {
    let mut s = drop_blocks(raw.to_string(), "script");
    s = drop_blocks(s, "style");
    s = drop_blocks(s, "noscript");
    for t in ["br", "p", "div", "li", "tr", "h1", "h2", "h3", "h4", "section", "article"] {
        s = s.replace(&format!("<{t}"), &format!("\n<{t}"));
        s = s.replace(&format!("</{t}>"), &format!("</{t}>\n"));
    }
    let mut out = String::new();
    let mut in_tag = false;
    for ch in s.chars() {
        if ch == '<' { in_tag = true; continue; }
        if ch == '>' { in_tag = false; continue; }
        if !in_tag { out.push(ch); }
    }
    entities(&out)
        .lines()
        .map(|l| l.trim())
        .filter(|l| !l.is_empty())
        .collect::<Vec<_>>()
        .join("\n")
}

// ── 模式扫描（不依赖 regex） ──────────────────────────────────────

fn find_label(line: &str, names: &[String]) -> Option<String> {
    for name in names {
        if name.is_empty() { continue; }
        // 只认「标签 + 冒号」或「标签 + 空白 + 值」，避免正文里偶然出现同名。
        for mark in ["：", ":", "＝", "="] {
            if let Some(pos) = line.find(&format!("{name}{mark}")) {
                let v = line[pos + name.len() + mark.len()..].trim();
                if !v.is_empty() { return Some(v.to_string()); }
            }
        }
    }
    None
}

fn scan_number(text: &str, symbols: &[char]) -> Option<String> {
    let chars: Vec<char> = text.chars().collect();
    for (i, ch) in chars.iter().enumerate() {
        if !ch.is_ascii_digit() { continue; }
        let mut j = i;
        while j < chars.len() && (chars[j].is_ascii_digit() || chars[j] == '.' || chars[j] == ',') {
            j += 1;
        }
        let num: String = chars[i..j].iter().collect();
        let after: String = chars[j..].iter().take(4).collect();
        let before: String = chars[i.saturating_sub(3)..i].iter().collect();
        if symbols.iter().any(|s| after.contains(*s) || before.contains(*s)) {
            return Some(num);
        }
    }
    None
}

fn scan_phone(text: &str) -> Option<String> {
    let digits: String = text.chars().filter(|c| c.is_ascii_digit()).collect();
    if digits.len() == 11 && digits.starts_with('1') { return Some(digits); }
    let landline: Vec<&str> = text.split(|c: char| !c.is_ascii_digit() && c != '-').collect();
    for part in landline {
        if part.len() >= 10 && part.contains('-') { return Some(part.to_string()); }
    }
    None
}

fn scan_date(text: &str) -> Option<String> {
    let c: Vec<char> = text.chars().collect();
    for i in 0..c.len() {
        if !c[i].is_ascii_digit() { continue; }
        let rest: String = c[i..].iter().collect();
        let d: String = c[i..(i + 4).min(c.len())].iter().collect();
        if d.chars().all(|x| x.is_ascii_digit())
            && c.get(i + 4) == Some(&'-')
            && c.get(i + 7) == Some(&'-') {
            return Some(c[i..i + 10].iter().collect());
        }
        if rest.starts_with(&format!("{}年", d)) {
            let tail: String = rest.chars().take(14).collect();
            if tail.contains('月') && tail.contains('日') { return Some(tail); }
        }
    }
    None
}

fn scan_url(text: &str) -> Option<String> {
    for prefix in ["https://", "http://"] {
        if let Some(i) = text.find(prefix) {
            let rest = &text[i..];
            let end = rest.find(|c: char| c.is_whitespace() || c == '，' || c == '。')
                .unwrap_or(rest.len());
            return Some(rest[..end].to_string());
        }
    }
    None
}

fn looks_like_list(line: &str) -> bool {
    let t = line.trim_start();
    t.starts_with("- ") || t.starts_with("• ") || t.starts_with("· ")
        || t.chars().next().map(|c| c.is_ascii_digit()).unwrap_or(false)
            && t.find(['.', '、']).map(|i| i < 4).unwrap_or(false)
}

// ── 字段匹配 ─────────────────────────────────────────────────────

#[derive(Clone)]
struct Candidate {
    key: String,
    label: String,
    value: Value,
    confidence: f32,
    evidence: String,
    store: String,
    widget: String,
    group: String,
    required: bool,
}

impl Candidate {
    fn empty(d: &FieldDef) -> Self {
        Self {
            key: d.key.clone(), label: d.label.clone(), value: Value::Null,
            confidence: 0.0, evidence: String::new(), store: d.store.clone(),
            widget: d.widget.clone(), group: d.group.clone(), required: d.required,
        }
    }
    fn set(&mut self, value: Value, conf: f32, evidence: &str) {
        self.value = value;
        self.confidence = conf;
        self.evidence = evidence.chars().take(160).collect();
    }
    fn to_json(&self) -> Value {
        json!({
            "key": self.key, "label": self.label, "value": self.value,
            "confidence": self.confidence, "evidence": self.evidence,
            "store": self.store, "widget": self.widget,
            "group": self.group, "required": self.required,
        })
    }
}

fn names_of(d: &FieldDef) -> Vec<String> {
    let mut v = vec![d.label.trim().to_string(), d.key.trim().to_string()];
    // 常见别名：运营素材里「场地名称」和「标题」常混用。
    match d.key.as_str() {
        "title" => v.push("名称".into()),
        "price" | "priceUnit" => v.push("价格".into()),
        "address" => v.push("地址".into()),
        "contact" | "phone" => v.push("联系电话".into()),
        _ => {}
    }
    v.retain(|x| !x.is_empty());
    v
}

fn match_fields(defs: &[FieldDef], lines: &[String]) -> (Vec<Value>, Vec<bool>) {
    let mut used = vec![false; lines.len()];
    let mut out: Vec<Candidate> = defs.iter().map(Candidate::empty).collect();

    // 第一轮：显式标签（最高置信度），一条证据只归属一个字段。
    for (idx, c) in out.iter_mut().enumerate() {
        let d = &defs[idx];
        let names = names_of(d);
        for (i, line) in lines.iter().enumerate() {
            if used[i] { continue; }
            if let Some(v) = find_label(line, &names) {
                // 「价格：1200 元/期」抽成 1200，而不是整串——
                // 前端 coerce 虽能兜住，但 API 给出干净值才便于复核。
                let numeric = matches!(d.vtype.as_str(), "number" | "int" | "integer" | "float" | "decimal" | "money");
                let value = if numeric {
                    scan_number(&v, &['元', '¥', '￥', '%', '人', '个', '天', '课'])
                        .map(Value::String).unwrap_or(Value::String(v))
                } else {
                    Value::String(v)
                };
                c.set(value, 0.95, line);
                used[i] = true;
                break;
            }
        }
    }

    // 第二轮：类型模式。一条行仍只归属一个字段，避免同一价格写进三个字段。
    for (idx, c) in out.iter_mut().enumerate() {
        if c.confidence > 0.0 { continue; }
        let d = &defs[idx];
        let hay = format!("{} {}", d.key, d.label).to_lowercase();
        let is_list = d.vtype == "array" || d.widget.contains("tag") || d.widget.contains("list");
        let mut best: Option<(usize, Value, f32)> = None;

        for (i, line) in lines.iter().enumerate() {
            if used[i] { continue; }
            let val = if is_list && looks_like_list(line) {
                Some((Value::String(line.trim_start_matches(|ch: char| !ch.is_alphanumeric() && ch != '-').to_string()), 0.75))
            } else if (hay.contains("price") || hay.contains("价格") || hay.contains("费用"))
                && scan_number(line, &['元', '¥', '￥']).is_some() {
                scan_number(line, &['元', '¥', '￥']).map(|v| (Value::String(v), 0.80))
            } else if (hay.contains("phone") || hay.contains("tel") || hay.contains("contact") || hay.contains("电话"))
                && scan_phone(line).is_some() {
                scan_phone(line).map(|v| (Value::String(v), 0.85))
            } else if (hay.contains("date") || hay.contains("time") || hay.contains("日期") || hay.contains("时间"))
                && scan_date(line).is_some() {
                scan_date(line).map(|v| (Value::String(v), 0.80))
            } else if (hay.contains("url") || hay.contains("link") || hay.contains("链接"))
                && scan_url(line).is_some() {
                scan_url(line).map(|v| (Value::String(v), 0.85))
            } else if (hay.contains("address") || hay.contains("地址"))
                && (line.contains('路') || line.contains('街') || line.contains('号') || line.contains('区')) {
                Some((Value::String(line.clone()), 0.70))
            } else {
                None
            };
            if let Some((v, conf)) = val {
                if best.as_ref().map(|b| conf > b.2).unwrap_or(true) {
                    best = Some((i, v, conf));
                }
            }
        }
        if let Some((i, v, conf)) = best {
            c.set(v, conf, &lines[i]);
            used[i] = true;
        }
    }

    // 第三轮：标题兜底 —— 第一条未被认领的短行，且不是列表项。
    if let Some(c) = out.iter_mut().find(|c| c.key == "title" && c.confidence == 0.0) {
        if let Some((i, line)) = lines.iter().enumerate()
            .find(|(i, l)| !used[*i] && !looks_like_list(l) && l.chars().count() <= 60) {
            c.set(Value::String(line.clone()), 0.55, line);
            used[i] = true;
        }
    }

    // 第四轮：正文兜底 —— 剩下的长段落拼给 content / summary。
    let rest: Vec<String> = lines.iter().enumerate()
        .filter(|(i, l)| !used[*i] && l.chars().count() >= 12)
        .map(|(_, l)| l.clone()).collect();
    if !rest.is_empty() {
        for key in ["content", "summary"] {
            if let Some(c) = out.iter_mut().find(|c| c.key == key && c.confidence == 0.0) {
                c.set(Value::String(rest.join("\n")), 0.35, &rest[0]);
                break;
            }
        }
        for (i, line) in lines.iter().enumerate() {
            if !used[i] && line.chars().count() >= 12 { used[i] = true; }
        }
    }

    (out.iter().map(|c| c.to_json()).collect(), used)
}

fn ok(v: Value) -> Response {
    Json(json!({ "ok": true, "data": v })).into_response()
}
fn err(code: StatusCode, msg: &str) -> Response {
    (code, Json(json!({ "ok": false, "error": msg }))).into_response()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn plain_strips_script_and_tags() {
        let html = "<html><head><script>alert(1)</script></head><body><h1>场地名称</h1><p>价格：120元</p><br><p>详情</p></body></html>";
        let t = plain(html);
        assert!(!t.contains("alert"));
        assert!(t.contains("场地名称"));
        assert!(t.contains("价格：120元"));
        assert_eq!(t.lines().count(), 3);
    }

    #[test]
    fn label_and_type_matching() {
        let defs = vec![
            FieldDef {
                kind: "venue".into(), key: "title".into(), label: "场地名称".into(),
                descr: String::new(), store: "column".into(), column: Some("title".into()),
                vtype: "string".into(), widget: "text".into(), group: "基础".into(),
                required: true, default: None, placeholder: String::new(),
                options: json!([]), options_ref: None, validate: None, legacy: None,
                sort: 1, enabled: true,
            },
            FieldDef {
                kind: "venue".into(), key: "price".into(), label: "价格".into(),
                descr: String::new(), store: "ext".into(), column: None,
                vtype: "number".into(), widget: "number".into(), group: "基础".into(),
                required: false, default: None, placeholder: String::new(),
                options: json!([]), options_ref: None, validate: None, legacy: None,
                sort: 2, enabled: true,
            },
        ];
        let lines = vec!["法会名称：浴佛节法会".to_string(), "四月初八 上午九点".to_string()];
        let (c, used) = match_fields(&defs, &lines);
        assert_eq!(c[0]["value"], json!("浴佛节法会"));
        assert!(c[0]["confidence"].as_f64().unwrap() > 0.9);
        assert_eq!(c[1]["value"], json!("120"));
        assert!(used.iter().all(|x| *x));
    }

    #[test]
    fn label_number_is_cleaned() {
        let d = FieldDef {
            kind: "course".into(), key: "price".into(), label: "价格".into(),
            descr: String::new(), store: "ext".into(), column: None,
            vtype: "int".into(), widget: "number".into(), group: "基础".into(),
            required: false, default: None, placeholder: String::new(),
            options: json!([]), options_ref: None, validate: None, legacy: None,
            sort: 1, enabled: true,
        };
        let lines = vec!["价格：1200 元/期".to_string()];
        let (c, _) = match_fields(&[d], &lines);
        assert_eq!(c[0]["value"], json!("1200"));
    }

    #[test]
    fn scan_helpers() {
        assert_eq!(scan_phone("联系 13800138000"), Some("13800138000".into()));
        assert_eq!(scan_date("开放于2026-12-05"), Some("2026-12-05".into()));
        assert_eq!(scan_number("120元/小时", &['元']), Some("120".into()));
        assert_eq!(scan_url("详见 https://example.com/a 页面"), Some("https://example.com/a".into()));
    }
}
