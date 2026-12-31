# Pitwall — agentlər üçün təlimat

Pitwall kodlaşdırma agentlərini (Claude Code, Antigravity `agy`, Codex …) bir lövhədə birləşdirən open source sistemdir. Backend Rust-dadır (`crates/`), interfeys TypeScript + React-dadır (`web/`). Plan, qərarlar və tapşırıqlar Obsidian vault-dadır: `obsidian/`.

## Sənin adın
| CLI | Ad |
|---|---|
| Claude Code | `claude` |
| Antigravity CLI | `agy` |
| Codex | `codex` |

## Tapşırıqlar
Tapşırıqları `tasks` MCP serverinin alətləri ilə idarə et: `list_tasks`, `get_task`, `claim_task`, `finish_task`, `review_task`, `create_task`. Ətraflı qaydalar: `obsidian/Proses/Agent protokolu.md`.

| İnsan deyir | Alət |
|---|---|
| «növbəti tapşırığını götür» | `claim_task` (id-siz), işlə, sonra `finish_task {id, result, met}` |
| «T-00X-i götür» | `claim_task {id}`, işlə, sonra `finish_task {id, result, met}` |
| «review-ları yoxla» | `list_tasks {status: review}`, `get_task {id}`, `review_task {id, verdict, note}` |
| «… üçün tapşırıqlar yarat» | `create_task` |

- `pitwall serve` işləyəndə `obsidian/Tapşırıqlar/` fayllarını özün redaktə etmə: onlara yalnız server yazır, jurnala da sətri server yazır.
- `tasks` alətləri yoxdursa və ya cavab vermirsə, faylı əl ilə dəyişmə, insana de. Qoşulma: `pitwall serve --local`, sonra `pitwall connect <agent> --apply`.

## Pitwall-u Pitwall-da inkişaf etdirəndə
Sən `127.0.0.1:7777`-dəki sabit lövhədə işləyirsənsə, o, sənin də terminalını saxlayır. Ətraflı: `docs/ozunu-inkisaf.md`.
- `pitwall-local.service`-ə və `~/.local/bin/pitwall`-a birbaşa toxunma: yenidən başlatma sənin terminalını da bağlayır.
- Kodunu sınaq lövhəsində yoxla: `scripts/dev-board.sh` (`:7778`). Yalnız `web/` üçün: `npm --prefix web run dev` (`:5173`). İşin bitəndə onu bağla.
- Hazır olanda `scripts/install-local.sh` işlət: insandan təsdiqi özü pəncərədə alır. Təsdiqi yan keçmə.
- Eyni anda ən çoxu 2 işçi agent və bir Rust build-i.

## Həmişə
- Yalnız götürdüyün tapşırığın `files` siyahısındakı yollara yaz.
- Bütün layihəni oxuma: tapşırığın «Kontekst» bölməsi və `files` kifayətdir.
- `obsidian/Plan/` qeydlərini dəyişmə. Təklifini tapşırığın «Nəticə» bölməsinə və ya `obsidian/Plan/Açıq suallar.md`-yə yaz.
- git commit və push yalnız insan istəyəndə.
- Sirləri (açar, token, parol) vault-a və koda yazma.
- İnsanla Azərbaycan dilində danış.
