---
tags: [proses]
updated: 2026-12-14
---
# Tapşırıq formatı

Bu müqavilədir: Mərhələ 0-da agentlər ona əl ilə əməl edir, Mərhələ 2-dən isə `pitwall-core` proqramla əməl edəcək. Formatda edilən hər dəyişiklik [[Qərarlar]]-a yazılır.

## Fayl
- Yeri: `obsidian/Tapşırıqlar/<ID>.md`
- ID: `T-` və 3 rəqəm (`T-001`). Yeni ID mövcud ən böyük ID-dən bir artıq olur. Faylın adı ID ilə eynidir.

## Frontmatter
| Sahə | Dəyər | Məcburi | Kim yazır | Mənası |
|---|---|---|---|---|
| `id` | `T-001` | ✓ | yaradan | |
| `title` | mətn | ✓ | yaradan | qısa ad |
| `status` | todo, in_progress, review, done | ✓ | keçidlər | aşağıdakı cədvələ bax |
| `role` | planner, reviewer, frontend, backend | ✓ | yaradan | tapşırığı kim götürə bilər |
| `owner` | agent adı | — | yaradan | yazılıbsa, yalnız bu agent götürür |
| `claimed_by` | agent adı | — | claim | üzərində işləyən agent |
| `files` | yol və ya glob siyahısı | ✓ | yaradan | agentin yaza biləcəyi yerlər |
| `depends_on` | ID siyahısı | — | yaradan | bunlar əvvəlcə `done` olmalıdır |
| `phase` | rəqəm | — | yaradan | [[Mərhələlər]] |
| `created`, `updated` | `YYYY-MM-DD` | ✓ | hər dəyişiklikdə | |
| `tags` | `[tapşırıq]` | ✓ | yaradan | Obsidian üçün |

## Statuslar və keçidlər
| Keçid | Alət (Mərhələ 2) | Kim edir | Şərt |
|---|---|---|---|
| — → `todo` | `create_task` | planner, insan | |
| `todo` → `in_progress` | `claim_task` | `owner` və ya rolu uyğun gələn agent | `depends_on`-dakı hamısı `done`-dır; aktiv tapşırıqlarla `files` toqquşması yoxdur |
| `in_progress` → `review` | `finish_task` | `claimed_by` | «Nəticə» bölməsi doldurulub |
| `review` → `done` | `review_task` (təsdiq) | reviewer, insan | reviewer `claimed_by` ilə eyni deyil |
| `review` → `todo` | `review_task` (rədd) | reviewer, insan | səbəb «Review» bölməsinə yazılır, `claimed_by` boşaldılır |
| `in_progress` → `todo` | — | yalnız insan | agent ilişib qalanda |

## Bölmələr
1. `## Tapşırıq`: nə etmək lazımdır.
2. `## Meyar`: yoxlanıla bilən checklist (`- [ ]`).
3. `## Kontekst`: agentin bilməli olduğu hər şey, ən çox 3000 simvol. Agent bundan əlavə yalnız `files`-dakı yolları oxuyur.
4. `## Nəticə`: işləyən agent yazır: nə dəyişdi, necə yoxlanılır, nə qaldı.
5. `## Review`: reviewer yazır.

## Fayl toqquşması
İki tapşırığın `files` siyahıları üst-üstə düşürsə (eyni yol, ya da biri digərinin içindədirsə), onlar eyni anda `in_progress` ola bilməz. Belə halda `claim` rədd olunur.

## `list_tasks` görünüşü (Mərhələ 2)
Hər tapşırıq bir sətirdə göstərilir: `T-003 todo frontend agy — Terminal node React Flow lövhəsində`
