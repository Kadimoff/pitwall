---
tags: [plan]
updated: 2026-12-14
---
# Rollar

Rollar iki qatdandır: **agent rolları** agentin hansı alətləri və faylları istifadə etdiyini, **insan rolları** isə kimin nə edə bildiyini müəyyən edir.

## Agent rolları
| Rol | MCP alətləri | Yaza bildiyi yerlər | İcazə rejimi (Mərhələ 4+) |
|---|---|---|---|
| planner | `create_task`, `list_tasks`, `get_task` | heç yerə yazmır, yalnız oxuyur | plan |
| reviewer | `review_task`, `list_tasks`, `get_task` | yazmır; oxuyur, test işlədir | yazma yoxdur |
| frontend | `claim_task`, `finish_task`, `list_tasks`, `get_task` | `web/` | redaktələri təsdiqlə |
| backend | `claim_task`, `finish_task`, `list_tasks`, `get_task` | `crates/`, kök konfiqurasiya | redaktələri təsdiqlə |

## Hazırkı təyinat (lokal)
| Agent | CLI | Rollar |
|---|---|---|
| `claude` | Claude Code | planner, reviewer, backend |
| `agy` | Antigravity CLI | frontend |
| `codex` | Codex | backend (istifadə olunsa, bax [[Açıq suallar]] Q-005) |

## Qaydalar
- Tapşırıq rola verilir (`role: frontend`). `owner` yazılıbsa, tapşırığı yalnız həmin agent götürə bilər.
- Tapşırığı yerinə yetirən agent (`claimed_by`) onu özü review edə bilməz. claude-un gördüyü işi insan və ya başqa reviewer yoxlayır.
- Agent yalnız tapşırığın `files` siyahısındakı yollara yazır. Bu siyahı rolun fayl sərhədindən kənara çıxa bilməz.
- Mərhələ 0-da bu qaydalara agentlər özləri əməl edir. Mərhələ 2-dən etibarən server onları agentin tokeninə görə yoxlayır.

## İnsan rolları (Mərhələ 7)
| Rol | İcazələr |
|---|---|
| admin | server ayarları, agent kataloqu, runner-lər, istifadəçilər |
| member | öz runner-ində agent açmaq, tapşırıq və workflow yaratmaq, öz konsoluna yazmaq, başqalarının konsolunu izləmək |
| viewer | lövhəni və tapşırıqları yalnız görmək |

Hər agent sessiyası bir insana məxsusdur və onun hesabı ilə işləyir. Şəxsi abunəlikləri komanda arasında paylaşmırıq, bax [[Təhlükəsizlik#Hesablar]].
