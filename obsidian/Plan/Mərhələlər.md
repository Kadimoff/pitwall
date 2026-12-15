---
tags: [plan]
updated: 2026-12-14
---
# Mərhələlər

Hər mərhələnin sonunda işləyən bir şey olur. Tapşırıqların siyahısı: [[Lövhə.base]].

## Mərhələ 0 — Proses
Proqram yazılmazdan əvvəl iş axınını əl ilə qururuq.
- Bu vault, [[Agent protokolu]], [[Tapşırıq formatı]], tapşırıq şablonu.
- `AGENTS.md` və `CLAUDE.md`: agentlər protokolu bu fayllardan tapır.
- **Bitmə meyarı:** claude bir tapşırıq yaradır → agy onu götürüb bitirir → claude yoxlayır. Bütün addımlar yalnız fayllar üzərində gedir.
- Vəziyyət: qurulub (2026-12-14), ilk sınaq gözlənilir.

## Mərhələ 1 — Spike: lövhədə terminal
Ən riskli hissəni yoxlayırıq: zoom olunan canvas-da real terminal.
- [[T-001]] repo skeleti · [[T-002]] PTY ⇄ WebSocket · [[T-003]] terminal node · [[T-004]] inteqrasiya
- **Bitmə meyarı:** brauzerdə lövhə açılır, üzərində `claude` və `agy` işləyən 2 terminal var. 50–200% zoom-da mətn oxunaqlıdır, siçanla seçim dəqiqdir.

## Mərhələ 2 — Tapşırıq lövhəsi (MCP)
- [[T-005]] orch-core · [[T-006]] MCP serveri · [[T-007]] agentləri qoşmaq + smoke test
- **Bitmə meyarı:** [[Agent protokolu]]-ndakı addımlar MCP alətləri ilə işləyir. Eyni anda iki agent eyni tapşırığı götürməyə çalışanda yalnız biri götürə bilir.

## Mərhələ 3 — Lövhə interfeysi
- Kanban qutusu (tapşırıqlar canlı görünür), agent statusu (işləyir / gözləyir / hazırdır), komanda paneli (`@ad …`, `spawn 2 codex`), workspace tabları.
- **Bitmə meyarı:** tapşırığı lövhədən yaradıb agentə yönəltmək mümkündür.

## Mərhələ 4 — Orkestrator
- Boş agenti oyatmaq (terminala yazmaqla və ya headless), işi rola görə paylamaq, hər tapşırığa ayrıca git worktree, vaxt limitləri, eyni anda işləyən agent sayına limit.
- **Bitmə meyarı:** [[İş axını.canvas]]-dakı «Siz →» addımlarına artıq ehtiyac qalmır.

## Mərhələ 5 — Workflow
- Qutular arasındakı xətlər workflow olur. Format JSON Canvas (`.canvas`) olduğu üçün Obsidian-da da görünür. İcra zamanı node-ların rəngi statusa görə dəyişir.
- **Bitmə meyarı:** `plan → frontend ∥ backend → review → təsdiq` workflow-u bir düymə ilə işə düşür.

## Mərhələ 6 — Davamlılıq
- Lövhəni saxlamaq və bərpa etmək (hər agentin öz resume əmri ilə), qruplar, işin xülasə ilə başqa agentə ötürülməsi, loop-lar.

## Mərhələ 7 — Server və komanda
- Giriş (passkey/OIDC), insan rolları, runner (hər üzvün öz kompüterində), Tailscale, sandbox (bubblewrap/Docker), audit log, konsol paylaşımı (bir nəfər yazır, qalanları izləyir).
- Ətraflı: [[Rollar]], [[Təhlükəsizlik]].
