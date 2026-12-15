---
tags: [plan]
updated: 2026-12-14
---
# Vizyon

## Problem
Bir neçə kodlaşdırma agenti (Claude Code, Antigravity `agy`, Codex …) eyni layihədə paralel işləyəndə bu problemlər yaranır:
- hansı agentin işlədiyi, hansının sizi gözlədiyi görünmür;
- tapşırığı bir agentdən digərinə ötürmək əl ilə kopyala-yapışdır deməkdir;
- agentlər eyni faylları eyni anda dəyişə bilir;
- hər agent bütün layihəni yenidən oxuyur və token xərclənir.

## Nə qururuq
**Orch**: agentlər üçün ortaq iş yeri.
1. **Lövhə:** sonsuz canvas. Üzərində real terminallar (hər birində bir agent CLI), kanban və qeydlər olur.
2. **Tapşırıq lövhəsi (MCP):** agentlər tapşırıq yaradır, götürür, bitirir və yoxlayır. Tapşırıqlar Obsidian-da Markdown faylıdır.
3. **Workflow:** lövhədəki qutular arasındakı xətlər, n8n-dəki kimi. Bir agent işini bitirəndə növbəti agentə tapşırıq gedir.
4. **Orkestrator:** boşalan agenti özü oyadır və işi rollara görə paylayır.

Fərqimiz: open source-dur, Linux-dan başlayır, koordinasiya MCP və Obsidian üzərindədir, əlavə LLM xərci yoxdur.

## Kim üçün
- Əvvəl: bir developer, öz kompüterində, öz abunəlikləri ilə.
- Sonra: kiçik komanda, şəxsi serverdə ([[Mərhələlər#Mərhələ 7 — Server və komanda]]).

## Prinsiplər
1. **Fayl əsas mənbədir.** Tapşırıq, workflow və plan oxunaqlı fayllardır, interfeys isə onları göstərir.
2. **Agent adları kodda yazılmır.** Yeni CLI qoşmaq üçün konfiqurasiyaya bir blok əlavə etmək kifayətdir.
3. **Lokal rejim server rejiminin kiçik formasıdır.** Serverə köçəndə kodu yenidən yazmaq lazım olmamalıdır.
4. **Son söz insanındır.** Silmə, birləşdirmə və icazə rejimini artırmaq üçün insanın təsdiqi lazımdır.
5. **Token qənaəti.** Agent yalnız öz tapşırığını və öz fayllarını oxuyur.

## Nə etmirik (indilik)
- Səsli idarəetmə, sənəd və diaqram studiyaları, lövhədə rəsm.
- Öz LLM planlayıcımız. Planlayıcı agentlərdən biridir (`claude`).
- Yalnız bir platforma üçün tətbiq.
