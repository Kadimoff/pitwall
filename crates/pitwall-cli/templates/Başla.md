---
tags: [başla]
---
# Başla

Bu qovluq layihənin tapşırıqlarını saxlayır. Onu `pitwall init` yaradıb. Obsidian-da vault kimi açmaq olar, adi Markdown redaktoru da kifayətdir.

| Qovluq | Nə var |
|---|---|
| `Tapşırıqlar/` | Hər tapşırıq bir fayldır (`T-001.md` …). `pitwall serve` işləyəndə onlara yalnız server yazır. |
| `Jurnal/` | Hər status keçidi günün faylına (`YYYY-MM-DD.md`) bir sətir kimi yazılır. |
| `Proses/` | Agentlərin qaydaları: [[Agent protokolu]]. |
| `Şablonlar/` | Tapşırıq faylının forması: [[Tapşırıq]]. |

## Necə işləyir
1. Layihənin kökündə serveri işə sal: `pitwall serve --local`. Lövhə: http://127.0.0.1:7777.
2. Hər agent CLI-ı bir dəfə qoş: `pitwall connect claude --apply` (`codex`, `agy` də eyni cür).
3. Planner agentə de: «… üçün tapşırıqlar yarat». Sonra hər agentə: «növbəti tapşırığını götür».
4. Bitən iş «review» sütununa düşür. Onu lövhənin tapşırıqlar panelindən və ya reviewer agentlə qəbul et.
