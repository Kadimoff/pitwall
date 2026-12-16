---
tags: [proses]
---
# Agent protokolu

> [!important] Tapşırıqlar `tasks` MCP alətləri ilə dəyişir
> Agent tapşırığı `tasks` MCP serverinin alətləri ilə götürür, bitirir, yoxlayır və yaradır. `pitwall serve` işləyəndə agent `Tapşırıqlar/` fayllarını özü redaktə etmir, onlara yalnız server yazır. Alətlər əlçatan deyilsə, agent faylı əl ilə dəyişmir, insana deyir.

## Agent adları
| CLI | Ad |
|---|---|
| Claude Code | `claude` |
| Codex | `codex` |
| Antigravity CLI | `agy` |

Hər agentin rolları (`planner`, `reviewer`, `backend`, `frontend` …) `~/.config/pitwall/agents.yaml`-dadır. Hansı aləti kimin işlədə biləcəyini server rola görə yoxlayır.

## İnsan nə deyir, agent hansı aləti çağırır
| İnsan deyir | Alət |
|---|---|
| «növbəti tapşırığını götür» | `claim_task` (id-siz) → işləmək → `finish_task {id, result, met}` |
| «T-004-ü götür» | `claim_task {id}` → işləmək → `finish_task` |
| «review-ları yoxla» | `list_tasks {status: review}` → `get_task {id}` → `review_task {id, verdict, note}` |
| «… üçün tapşırıqlar yarat» | `create_task`, hər tapşırıq üçün bir dəfə (planner) |
| «vəziyyət nədir» | `list_tasks`, `get_task {id}` |

## İşləmək
- **Oxu:** tapşırığın «Tapşırıq», «Meyar» və «Kontekst» bölmələrini və `files`-dakı yolları. Bütün layihəni oxuma.
- **Yaz:** yalnız `files`-dakı yollara. Kənara çıxmaq lazım gəlsə, dayan, səbəbi «Nəticə»-yə yaz və insana de.
- git commit və push yalnız insan istəyəndə.
- Sirləri (açar, token, parol) tapşırığa, jurnala və koda yazma.

## Bitirmək
`finish_task {id, result, met}`:
- `result`: nə dəyişdi, necə yoxlamaq olar, nə qaldı.
- `met`: ödənən meyarların nömrələri (1-dən). Hamısı ödənməyibsə, səbəbini `result`-a yaz.

Tapşırıq `review`-a keçir. Öz işini özün qəbul etmə: onu insan və ya başqa reviewer agent qəbul edir.
