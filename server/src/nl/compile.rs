//! view_schema（块级）→ ui_schema（组件级）编译。
//!
//! 为什么要有这一层：块级描述是给运营看的（「把价格块挪到标题下面」），
//! 组件级是给渲染器看的（id + children + 数据绑定）。运营不需要知道
//! Container 的 padding，渲染器也不需要认识 price 块 —— 编译把两者解耦，
//! 于是**两个端只需要实现一套组件渲染器**，不必再养一套块渲染器。
//!
//! 块类型固定 8 个，覆盖现有全部详情页；未知块跳过并回传告警（发布门禁会拦）。

use serde_json::{json, Map, Value};

/// 编译产物最大嵌套深度上限。小程序 template 递归到 7~8 层就会出问题，
/// 这里留足余量：编译出来的树本来就只有 root → 组件 两层。
pub const MAX_DEPTH: usize = 5;

/// 把 props 里的 `"$bind:/path"` 简写统一成 `{"$bind":"/path"}`。
///
/// 块级描述用简写是为了运营手写方便；组件级用对象形式是为了和 visibleIf、
/// actions 里的绑定保持一致。
fn bindify(v: &Value) -> Value {
    match v {
        Value::String(s) => match s.strip_prefix("$bind:") {
            Some(path) => json!({ "$bind": path.trim() }),
            None => v.clone(),
        },
        Value::Array(a) => Value::Array(a.iter().map(bindify).collect()),
        Value::Object(m) => Value::Object(m.iter().map(|(k, x)| (k.clone(), bindify(x))).collect()),
        _ => v.clone(),
    }
}

fn bind(path: &str) -> Value {
    json!({ "$bind": path })
}

fn not_empty(path: &str) -> Value {
    json!({ "$bind": path, "op": "notEmpty" })
}

/// 编译入口：返回 (ui_schema, warnings)。
pub fn view_to_ui(view: &Value) -> (Value, Vec<String>) {
    let mut warns: Vec<String> = Vec::new();
    let blocks = view
        .get("blocks")
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default();
    if blocks.is_empty() {
        warns.push("view_schema 没有 blocks，编译结果只有空容器".into());
    }

    let mut comps: Vec<Value> = Vec::new();
    let mut children: Vec<String> = Vec::new();
    let mut has_action_bar = false;

    for (i, b) in blocks.iter().enumerate() {
        let ty = b.get("type").and_then(Value::as_str).unwrap_or("");
        let raw_props = b.get("props").cloned().unwrap_or(json!({}));
        let props = bindify(&raw_props);
        // 块级 when → 组件级 visibleIf（同样支持 $bind: 简写）
        let when = b.get("when").map(|v| bindify(v));
        let base = format!("{ty}_{i}");

        let mut push = |id: String, comp: Value| {
            children.push(id);
            comps.push(comp);
        };

        match ty {
            "hero" => {
                let mut p = Map::new();
                for k in ["images", "videos", "cover"] {
                    if let Some(v) = props.get(k) {
                        p.insert(k.to_string(), v.clone());
                    }
                }
                push(
                    base.clone(),
                    json!({
                        "id": base, "type": "HeroMedia", "props": Value::Object(p),
                        "style": { "width": "100%", "height": 460 },
                        "visibleIf": when,
                    }),
                );
            }

            "title" => {
                let text_id = format!("{base}_text");
                push(
                    text_id.clone(),
                    json!({
                        "id": text_id, "type": "Text",
                        "props": { "content": props.get("text").cloned().unwrap_or(bind("/title")) },
                        "style": { "fontSize": 36, "fontWeight": "bold", "color": "#111111" },
                        "visibleIf": when,
                    }),
                );
                if props.get("tags").is_some() {
                    let tag_id = format!("{base}_tags");
                    push(
                        tag_id.clone(),
                        json!({
                            "id": tag_id, "type": "TagGroup",
                            "props": { "items": props.get("tags").cloned().unwrap() },
                            "visibleIf": not_empty("/categories/names"),
                        }),
                    );
                }
            }

            "price" => push(
                base.clone(),
                json!({
                    "id": base, "type": "PriceHeader",
                    "props": {
                        "amountYuan": props.get("amount").cloned().unwrap_or(bind("/priceYuan")),
                        "hot": bind("/featured"),
                    },
                    "visibleIf": when.unwrap_or_else(|| json!({ "$bind": "/price", "op": "gt", "value": 0 })),
                }),
            ),

            "infoRows" => {
                let rows = raw_props
                    .get("rows")
                    .and_then(Value::as_array)
                    .cloned()
                    .unwrap_or_default();
                if rows.is_empty() {
                    warns.push(format!("{base}: infoRows 没有 rows"));
                }
                for (j, r) in rows.iter().enumerate() {
                    let id = format!("{base}_{j}");
                    let value = bindify(&r.get("value").cloned().unwrap_or(json!("")));
                    let vis = match value.get("$bind").and_then(Value::as_str) {
                        Some(p) => not_empty(p),
                        None => json!(true),
                    };
                    push(
                        id.clone(),
                        json!({
                            "id": id, "type": "InfoRow",
                            "props": {
                                "icon": r.get("icon").cloned().unwrap_or(json!("dot")),
                                "label": r.get("label").cloned().unwrap_or(json!("")),
                                "value": value,
                            },
                            "visibleIf": vis,
                        }),
                    );
                }
            }

            "tabs" => push(
                base.clone(),
                json!({
                    "id": base, "type": "RichTextTabs",
                    "props": { "tabs": props.get("tabs").cloned().unwrap_or(json!([])) },
                    "visibleIf": when,
                }),
            ),

            "venues" => push(
                base.clone(),
                json!({
                    "id": base, "type": "VenueLinkCard",
                    "props": {
                        "title": props.get("title").cloned().unwrap_or(json!("上课场馆")),
                        "venues": props.get("items").cloned().unwrap_or(bind("/relations/venues")),
                    },
                    "visibleIf": when.unwrap_or_else(|| not_empty("/relations/venues")),
                    "actions": { "onItemTap": [
                        { "type": "NAVIGATE_CONTENT",
                          "payload": { "kind": "venue", "id": "$item/id" } }
                    ]},
                }),
            ),

            "specs" => push(
                base.clone(),
                json!({
                    "id": base, "type": "SpecList",
                    "props": {
                        "title": props.get("title").cloned().unwrap_or(json!("可选规格与费用")),
                        "items": props.get("items").cloned().unwrap_or(bind("/relations/specs")),
                    },
                    // 规格走 article_relation（渲染层已把 ext 兜底合并进 /relations/specs），
                    // 绑定 /ext/relations/specs 会永远为空 —— 曾导致规格表从不显示。
                    "visibleIf": when.unwrap_or_else(|| not_empty("/relations/specs")),
                    "fallback": { "strategy": "HIDE" },
                }),
            ),

            "actionBar" => {
                has_action_bar = true;
                let phone = props.get("phone").cloned().unwrap_or(bind("/contact"));
                push(
                    base.clone(),
                    json!({
                        "id": base, "type": "FixedActionBar",
                        "props": {
                            "phone": phone,
                            "primaryText": props.get("primaryText").cloned().unwrap_or(json!("联系我们")),
                        },
                        "actions": { "onPrimaryTap": [
                            { "type": "MAKE_PHONE_CALL", "payload": { "phoneNumber": phone } }
                        ]},
                    }),
                );
            }

            other => warns.push(format!(
                "{base}: 未知块类型「{other}」，已跳过（可用：hero/title/price/infoRows/tabs/venues/specs/actionBar）"
            )),
        }
    }

    let root_style = if has_action_bar {
        json!({ "display": "flex", "flexDirection": "column", "paddingBottom": 140 })
    } else {
        json!({ "display": "flex", "flexDirection": "column" })
    };
    let mut all = vec![json!({
        "id": "root", "type": "Container", "style": root_style, "children": children,
    })];
    all.extend(comps);

    let ui = json!({
        "protocolVersion": view.get("protocolVersion").cloned().unwrap_or(json!("1.0")),
        "designWidth": view.get("designWidth").cloned().unwrap_or(json!(750)),
        "rootId": "root",
        "components": all,
    });
    (ui, warns)
}

/// 组件树最大嵌套深度（从 rootId 起算）。发布门禁用它拦住过深的模板。
pub fn max_depth(ui: &Value) -> usize {
    let comps = ui.get("components").and_then(Value::as_array);
    let Some(comps) = comps else { return 0 };
    let mut index: std::collections::HashMap<&str, &Value> = std::collections::HashMap::new();
    for c in comps {
        if let Some(id) = c.get("id").and_then(Value::as_str) {
            index.insert(id, c);
        }
    }
    fn walk<'a>(
        id: &str,
        index: &std::collections::HashMap<&str, &'a Value>,
        depth: usize,
    ) -> usize {
        if depth > 32 {
            return depth; // 防御环形引用
        }
        let Some(node) = index.get(id) else { return depth };
        let Some(children) = node.get("children").and_then(Value::as_array) else {
            return depth;
        };
        children
            .iter()
            .filter_map(Value::as_str)
            .map(|c| walk(c, index, depth + 1))
            .max()
            .unwrap_or(depth)
    }
    let root = ui.get("rootId").and_then(Value::as_str).unwrap_or("root");
    walk(root, &index, 1)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn view(blocks: Value) -> Value {
        json!({ "code": "t", "designWidth": 750, "blocks": blocks })
    }

    #[test]
    fn specs_binds_relations_not_ext() {
        let (ui, _) = view_to_ui(&view(json!([{ "type": "specs", "props": {} }])));
        let spec = ui["components"]
            .as_array()
            .unwrap()
            .iter()
            .find(|c| c["type"] == "SpecList")
            .expect("应生成 SpecList");
        assert_eq!(spec["props"]["items"]["$bind"], "/relations/specs");
        assert_eq!(spec["visibleIf"]["$bind"], "/relations/specs");
    }

    #[test]
    fn unknown_block_is_skipped_with_warning() {
        let (ui, warns) = view_to_ui(&view(json!([
            { "type": "hero", "props": {} },
            { "type": "nope", "props": {} }
        ])));
        assert_eq!(ui["components"].as_array().unwrap().len(), 2); // root + hero
        assert!(warns.iter().any(|w| w.contains("未知块类型")));
    }

    #[test]
    fn bind_shorthand_becomes_object() {
        let (ui, _) = view_to_ui(&view(json!([
            { "type": "title", "props": { "text": "$bind:/title" } }
        ])));
        let text = ui["components"]
            .as_array()
            .unwrap()
            .iter()
            .find(|c| c["type"] == "Text")
            .unwrap();
        assert_eq!(text["props"]["content"]["$bind"], "/title");
    }

    #[test]
    fn depth_counts_root_and_children() {
        let (ui, _) = view_to_ui(&view(json!([{ "type": "hero", "props": {} }])));
        assert_eq!(max_depth(&ui), 2);
    }

    #[test]
    fn cycle_does_not_hang() {
        let ui = json!({
            "rootId": "a",
            "components": [
                { "id": "a", "type": "Container", "children": ["b"] },
                { "id": "b", "type": "Container", "children": ["a"] }
            ]
        });
        // 环形引用必须在有限步内返回，不能栈溢出
        assert!(max_depth(&ui) >= 2);
    }
}
