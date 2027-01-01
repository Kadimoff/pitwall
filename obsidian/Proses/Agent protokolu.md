---
tags: [proses]
updated: 2026-12-15
---
# Agent protokolu

> [!important] Tapşırıqlar MCP alətləri ilə dəyişir
> Agent tapşırığı `tasks` MCP serverinin alətləri ilə götürür, bitirir, yoxlayır və yaradır. `pitwall serve` işləyəndə agent `Tapşırıqlar/` fayllarını **özü redaktə etmir**: fayllara yalnız server yazır ([[Qərarlar#D-007 — MCP HTTP üzərindən, agent tokeni ilə, fayllara tək proses yazır|D-007]]). Alətlər əlçatan deyilsə, agent faylı əl ilə dəyişmir, insana deyir.

Diaqram: [[İş axını.canvas]]

## Agent adları
| CLI | Ad | Rollar |
|---|---|---|
| Claude Code | `claude` | planner, reviewer, backend |
| Antigravity CLI | `agy` | frontend |
| Codex | `codex` | backend |

Ətraflı: [[Rollar]]. Hansı aləti kimin işlədə biləcəyini server rola görə yoxlayır.

## Qoşulma (bir dəfə)
1. Serveri adi terminaldan işə sal: `pitwall serve --local` (lövhə: `http://127.0.0.1:7777`).
2. Agentləri qoş:
   - `pitwall connect claude --apply`
   - `pitwall connect agy --apply`
   - `pitwall connect codex --apply`. Codex tokeni mühitdən oxuyur, ona görə codex-i işə salan shell-də əvvəl bunu işlət: `export PITWALL_TOKEN="$(pitwall token codex)"`.
3. `--apply`-sız `pitwall connect <agent>` yalnız əmri göstərir. Tokenlər `~/.config/pitwall/agents.yaml`-dadır; onları vault-a, koda və söhbətə yazma.

## İnsan nə deyir, agent hansı aləti çağırır
| İnsan deyir | Kim | Alət |
|---|---|---|
| «növbəti tapşırığını götür» | istənilən agent | `claim_task` (id-siz) → işləmək → `finish_task` |
| «T-004-ü götür» | istənilən agent | `claim_task {id}` → işləmək → `finish_task` |
| «review-ları yoxla» | reviewer | `list_tasks {status: review}` → `get_task {id}` → `review_task` |
| «… üçün tapşırıqlar yarat» | planner | `create_task` (hər tapşırıq üçün bir dəfə) |
| «T-00X-i ləğv et» | planner | `cancel_task {id, reason}` (yalnız todo) |
| «tapşırıqlara bax», «vəziyyət nədir» | istənilən agent | `list_tasks`, `get_task {id}` |

## 1. Götürmək: `claim_task`
- «növbəti tapşırığını götür» → `claim_task` (id-siz). «T-00X-i götür» → `claim_task {id: "T-00X"}`.
- Seçimi server edir:
  - `status: todo`;
  - `owner` sənin adındır, və ya `owner` boşdur və `role` sənin rollarından biridir;
  - `depends_on`-dakı bütün tapşırıqlar `done` və ya `cancelled`-dır;
  - `files` siyahısı başqa `in_progress` tapşırığın `files`-ı ilə üst-üstə düşmür;
  - bir neçə uyğun tapşırıq olanda ID-si ən kiçik olan seçilir.
- Cavab tapşırığın tam mətnidir. Ayrıca fayl oxumağa ehtiyac yoxdur.
- Server rədd etsə, səbəbi insana olduğu kimi de. «Uyğun tapşırıq yoxdur» cavabında «Mənə uyğun tapşırıq yoxdur» de və dayan. `files` toqquşmasında hansı tapşırıqla toqquşduğunu de.

## 2. İşləmək
- **Oxu:** tapşırığın «Tapşırıq», «Meyar» və «Kontekst» bölmələrini, «Kontekst»-də adı çəkilən faylları və `files`-dakı yolları. **Bütün layihəni oxuma.**
- **Yaz:** **yalnız** `files`-dakı yollara. Kənara çıxmaq lazım gəlsə, dayan, səbəbi «Nəticə»-yə yaz və insana de. Bu qaydanı hələ server yoxlamır: Mərhələ 4-dəki sandbox-a qədər agentin öz məsuliyyətindədir.
- `obsidian/Plan/` qeydlərini dəyişmə. Təklifin varsa, «Nəticə»-yə və ya `obsidian/Plan/Açıq suallar.md` faylına yaz.
- **De:** hər addımda `say {text}` ilə nə etdiyini bir qısa sətirlə de (ən çoxu 120 simvol), məsələn «App.tsx oxuyuram», «testlər keçdi». Cavab, nəticə və təkliflər üçün `reply` var.
- git commit və push etmə, yalnız insan istəyəndə.

## 3. Bitirmək: `finish_task`
`finish_task {id, result, met}` çağır:
- `result`: «Nəticə» bölməsinin mətni, Markdown ilə:
  - **Dəyişdi:** hansı fayllar dəyişdi, qısa izahla;
  - **Yoxlamaq:** nəticəni yoxlamaq üçün işlədiləcək əmrlər;
  - **Qaldı / risklər:** varsa.
- `met`: yerinə yetirdiyin «Meyar» bəndlərinin nömrələri, 1-dən başlayaraq (məsələn `[1, 2, 4]`). Server həmin bəndləri `- [x]` edir. İnsan qərarı tələb edən bəndi daxil etmə, «Nəticə»-də təklif kimi yaz.

Server statusu `review` edir, `updated`-i yeniləyir və jurnala sətir yazır. İnsana qısa xəbər ver: «T-00X review-a hazırdır».

## 4. Yoxlamaq: `review_task` (yalnız reviewer)
1. `list_tasks {status: review}` ilə review-dakı tapşırıqları tap. `claimed_by` sənin adındırsa, **özün yoxlama**, insana ver. Server də buna icazə vermir.
2. `get_task {id}` ilə tam mətni oxu. «Meyar»-ı bənd-bənd yoxla, «Nəticə → Yoxlamaq»-dakı əmrləri işlət.
3. Hər şey qaydasındadırsa: `review_task {id, verdict: "approve", note?}`. Status `done` olur. Komanda serverində (server rejimi, D-021) son söz insanındır: tapşırıq review-da qalır, frontmatter-ə `reviewed_by: <sənin adın>` yazılır, kartda «<ad> yoxladı» görünür. Done etməyi isə root və ya admin lövhədən edir.
4. Çatışmazlıq varsa: `review_task {id, verdict: "reject", note: "<nə çatışmır>"}`. `note` məcburidir. Server statusu `todo` edir, `claimed_by`-ı boşaldır (`owner` qalır) və qeydi «Review» bölməsinə yazır.

İnsan da yoxlaya bilər: Obsidian-da və ya lövhənin tapşırıqlar panelində ([[T-015]]-dən sonra). Panelin «Review» sütununda tapşırıqları seçib «Qəbul et (N)» ilə birdən qəbul etmək olur. Server rejimində qəbul və rədd yalnız root və adminlərindir.

### Ləğv: `cancel_task` (D-021)
Lazım olmayan tapşırıq silinmir, ləğv edilir: status `cancelled` olur, səbəb «Review» bölməsinə yazılır, jurnala sətir düşür.
- Planner yalnız heç kimin götürmədiyi (todo) tapşırığı `cancel_task {id, reason}` ilə ləğv edir. Səbəb məcburidir, məsələn «T-161 bu işi gördü».
- Götürülmüş və ya review-dakı tapşırığı yalnız insan lövhənin tapşırıqlar panelindən ləğv edir. Server rejimində bunu root və adminlər edir.
- Ləğv edilmiş tapşırığı heç kim götürmür. Ondan asılı tapşırıqlar isə götürülə bilir: `depends_on`-da bitmiş sayılır.

## 5. Yaratmaq: `create_task` (yalnız planner)
`create_task` ilə hər tapşırıq üçün bunları ver: `title`, `role`, `owner?`, `files`, `depends_on`, `phase?`, `task`, `criteria`, `context`. ID-ni, tarixləri və faylın formatını ([[Tapşırıq formatı]]) server təyin edir.
- Bir tapşırıq bir agentin bir oturumda bitirə biləcəyi qədər iş olsun.
- `files` siyahısı mümkün qədər dar olsun və rolun sərhədindən çıxmasın ([[Rollar]]). Crate-in `Cargo.toml`-una toxunan tapşırığa `Cargo.lock` da yazılsın.
- «Meyar»-dakı hər bənd yoxlanıla bilən olsun: konkret əmr və ya gözlənilən nəticə.
- «Kontekst» 3000 simvoldan çox olmasın (server yoxlayır). Agentin oxumalı olduğu faylları yolu ilə göstər.

## Jurnal
Hər status keçidindən sonra server `obsidian/Jurnal/<YYYY-MM-DD>.md` faylının «Agent qeydləri» bölməsinə özü sətir yazır:
`- HH:MM · <kim> · T-00X → <yeni status> — <başlıq>`

Agent jurnala sətir yazmır. Günün xülasəsini planner yazır («Nə etdik», «Növbəti addım»).

## Qadağalar
Bunları server bloklayır:
- statusu atlamaq (məsələn, `todo` → `done`);
- başqasının `in_progress` tapşırığını bitirmək;
- öz işini review etmək;
- rolundan kənar alət çağırmaq.

Bunlar agentin məsuliyyətindədir:
- `files`-dan kənara yazmaq;
- `pitwall serve` işləyəndə tapşırıq fayllarını əl ilə redaktə etmək;
- plan qərarlarını öz başına dəyişmək.

## MCP işləməyəndə
Alətlər cavab vermirsə (`pitwall serve` işləmir, token yoxdur və s.), agent insana bunu deyir və gözləyir. Server olmadan iş yalnız insan açıq şəkildə «əl ilə davam et» deyəndə gedir. O zaman Mərhələ 0-ın əl ilə yolu işləyir:
- **Götürmək:** yalnız frontmatter-də `status: in_progress`, `claimed_by: <ad>`, `updated: <bugün>`.
- **Bitirmək:** «Nəticə»-ni yaz, ödənən «Meyar» bəndlərini `- [x]` et, `status: review`.
- **Yoxlamaq:** `status: done` et, və ya «Review»-ya səbəb yazıb `status: todo` et və `claimed_by`-ı boşalt.
- **Jurnal:** sətri özün əlavə et.

Server yenidən işə düşəndə tapşırıq fayllarını oxuyur. Əl ilə edilən dəyişikliklər itmir.
