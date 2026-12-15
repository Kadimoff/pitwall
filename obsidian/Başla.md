---
tags: [moc]
updated: 2026-12-15
---
# Pitwall

Kodlaşdırma agentlərini (Claude Code, Antigravity `agy`, Codex və gələcəkdə başqaları) bir lövhədə birləşdirən open source sistem. Agentlər real terminallarda işləyir, işi bir-birinə ortaq tapşırıq lövhəsi (MCP) ilə ötürür. Tapşırıqlar bu vault-da Markdown faylı kimi saxlanılır.

> [!info] Bu vault nədir
> Pitwall-un tapşırıq lövhəsi bu qovluqdakı Markdown fayllarıdır: `Tapşırıqlar/` (bir tapşırıq, bir fayl) və `Jurnal/` (günün keçidləri). `pitwall serve` onlara yazır, agentlər MCP alətləri ilə ([[Agent protokolu]]) işləyir, insan isə hər şeyi Obsidian-da görür.

## Buradan başla
- [[Lövhə.base|Tapşırıq lövhəsi]]: bütün tapşırıqlar, statusa görə
- [[Agent protokolu]]: agentlər tapşırığı necə götürür, bitirir və yoxlayır
- [[Mərhələlər]]: yol xəritəsi

## Plan
- [[Vizyon]]: nə qururuq və niyə
- [[Arxitektura]] · [[Arxitektura.canvas|diaqram]]
- [[Rollar]]: insan və agent rolları
- [[Təhlükəsizlik]]
- [[Qərarlar]]: qəbul edilmiş qərarlar (D-001…)
- [[Açıq suallar]]

## Proses
- [[Agent protokolu]]
- [[Tapşırıq formatı]]
- [[İş axını.canvas|İş axını (diaqram)]]
- Şablon: [[Şablonlar/Tapşırıq|Tapşırıq şablonu]]

## Jurnal
- `Jurnal/<YYYY-MM-DD>.md`: tapşırıq keçidlərini server yazır
