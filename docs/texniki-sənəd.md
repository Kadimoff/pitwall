# Pitwall: texniki sənəd və istifadə təlimatı

| | |
|---|---|
| Versiya | `pitwall 0.1.0` |
| Yenilənib | 2026-12-15 |
| Status | Erkən mərhələ: yalnız lokal rejim (`--local`), bir istifadəçi, bir kompüter |
| Kimin üçün | Pitwall-u işə salan və lövhədə agentlərlə işləyən insan; kodu dəyişən developer |

## Mündəricat
1. [Pitwall nədir](#1-pitwall-nədir)
2. [Quraşdırma](#2-quraşdırma)
3. [İşə salmaq](#3-işə-salmaq)
4. [Agentləri qoşmaq](#4-agentləri-qoşmaq)
5. [Lövhədən istifadə](#5-lövhədən-istifadə)
6. [Tapşırıqlar və protokol](#6-tapşırıqlar-və-protokol)
7. [Əsas agent: komandanı özü qurur](#7-əsas-agent-komandanı-özü-qurur)
8. [Handoff, Yaddaş və Loop-lar](#8-handoff-yaddaş-və-loop-lar)
9. [Arxitektura](#9-arxitektura)
10. [Fayllar və konfiqurasiya](#10-fayllar-və-konfiqurasiya)
11. [HTTP API](#11-http-api)
12. [MCP alətləri](#12-mcp-alətləri)
13. [Təhlükəsizlik](#13-təhlükəsizlik)
14. [Yoxlama və inkişaf](#14-yoxlama-və-inkişaf)
15. [Problemlərin həlli](#15-problemlərin-həlli)
16. [Məhdudiyyətlər](#16-məhdudiyyətlər)

---

## 1. Pitwall nədir
Pitwall kodlaşdırma agentlərinin CLI-larını (Claude Code `claude`, Antigravity `agy`, Codex `codex`, adi shell və s.) bir brauzer lövhəsində yan-yana işlədir. Hər agent real terminalda işləyir. Agentlər işi ortaq tapşırıq lövhəsi ilə bölüşür. Tapşırıqlar Obsidian vault-da adi Markdown faylları kimi saxlanılır, ona görə həm insan, həm agent eyni faylları görür.

### Əsas anlayışlar
| Anlayış | Nədir |
|---|---|
| **Lövhə** | Brauzerdəki sonsuz kətan (`http://127.0.0.1:7777`). Vəziyyəti serverdə saxlanılır, səhifə yenilənəndə heç nə itmir. |
| **Kart (konsol)** | Lövhədə bir terminal: shell və ya agent CLI. Prosesi serverdə yaşayır. |
| **Orkestrator** | Agentləri bir-birinə bağlayan kart. Ona naqillə bağlı agentlər bir komandadır. Əmr orkestratordan bütün bağlı agentlərə gedir. |
| **Naqil** | Kart ilə orkestrator arasındakı xətt. İş axını naqillər boyu gedir. |
| **Workspace** | Lövhənin tabı. Hər workspace-in öz kartları və öz tapşırıqları var. |
| **Tapşırıq** | `obsidian/Tapşırıqlar/T-XXX.md` faylı. Statusu `todo → in_progress → review → done` ardıcıllığı ilə dəyişir. |
| **Vault** | `obsidian/` qovluğu: plan, qərarlar, tapşırıqlar, jurnal. Obsidian ilə də açılır. |
| **Əsas (lider) agent** | Lövhə alətləri olan agent: komandanı özü yaradır, işi paylayır və sənə yalnız qərar lazım olanda sual verir. |

---

## 2. Quraşdırma
**Tələblər**
- Rust 1.89+ (edition 2024);
- Node.js 20.19+ və ya 22.12+, npm;
- Linux və ya macOS: terminallar PTY ilə işləyir;
- istəyə görə agent CLI-ları `PATH`-da: `claude`, `agy`, `codex`. Hansı CLI tapılmırsa, lövhə onu solğun göstərir.

```sh
cargo build                          # bütün Rust workspace-i
npm --prefix web install
npm --prefix web run build           # tip yoxlaması və web/dist
```

`pitwall` binarı `target/debug/pitwall`-dadır. Rahatlıq üçün `cargo install --path crates/pitwall-cli` ilə `~/.cargo/bin`-ə qoymaq olar.

---

## 3. İşə salmaq
```sh
npm --prefix web run build
cargo run -p pitwall-cli -- serve --local      # və ya: target/debug/pitwall serve --local
```
Sonra brauzerdə `http://127.0.0.1:7777` aç.

- `pitwall serve`-i adi terminaldan işə sal, Claude Code-un içindən yox: lövhədəki terminallar serverin mühitini (env) alır.
- İlk işə salınmada `~/.config/pitwall/agents.yaml` təzə tokenlərlə yaranır (icazələri `600`).

### `pitwall serve` bayraqları
| Bayraq | Default | Nə edir |
|---|---|---|
| `--local` | — | Yalnız `127.0.0.1`-də dinləyir, giriş yoxdur. Server rejimi olana qədər məcburidir. |
| `--port <PORT>` | `7777` | Port |
| `--web-dir <DIR>` | `web/dist` | Lövhənin build olunmuş faylları |
| `--tasks <DIR>` | `obsidian/Tapşırıqlar` | Tapşırıq qovluğu. Onun valideyni «Sənədlər» panelinin vault-udur. |
| `--journal <DIR>` | `obsidian/Jurnal` | Hər status keçidi günün jurnal faylına yazılır |
| `--board <FILE>` | `.pitwall/board.canvas` | Lövhənin vəziyyəti (JSON Canvas) |
| `--agents <FILE>` | `~/.config/pitwall/agents.yaml` | Agentlərin tokenləri və rolları |

### Digər əmrlər
| Əmr | Nə edir |
|---|---|
| `pitwall connect <claude\|agy\|codex> [--apply]` | Agent CLI-ına `tasks` MCP serverini əlavə edir. `--apply` olmadan yalnız əmri göstərir. |
| `pitwall token <agent>` | Agentin tokenini çap edir: `export PITWALL_TOKEN="$(pitwall token codex)"` |
| `pitwall --version` | Versiya |

---

## 4. Agentləri qoşmaq
Agentlər tapşırıq və lövhə alətlərini `http://127.0.0.1:7777/mcp` ünvanından alır. `pitwall serve` işləyərkən hər agenti bir dəfə qoş:

```sh
pitwall connect claude --apply
pitwall connect agy --apply
pitwall connect codex --apply
export PITWALL_TOKEN="$(pitwall token codex)"     # codex-i işə salan shell-də
```

- **Claude** üçün `connect` iki başlıq qeyd edir: `Authorization: Bearer $PITWALL_TOKEN` və `X-Pitwall-Session: ${PITWALL_SESSION}`. İkincisi agentin hansı kartda (və hansı workspace-də) olduğunu serverə deyir. Lövhədəki hər terminalın mühitində `PITWALL_SESSION` var.
- **Codex** tokeni `$PITWALL_TOKEN`-dən oxuyur (`--bearer-token-env-var`).
- **agy** hər MCP alətindən əvvəl icazə soruşur («Allow calling this tool?»). `pitwall connect agy --apply` bunu Pitwall-un alətləri üçün aradan qaldırır: `~/.gemini/antigravity-cli/settings.json` faylında `permissions.allow` siyahısına `mcp(tasks/<alət>)` qaydaları əlavə edir. Qaydalar tapşırıq alətləri, `board_status`, `send_message`, `read_terminal`, `ask_human` və `open_web` üçündür. Agent açmaq və dayandırmaq (`spawn_agent`, `stop_agent`) yenə soruşulur.
  - Faylın digər ayarları və qaydaları saxlanılır, açarlar əlifba sırasına düşür.
  - Təkrar işlədəndə dublikat yaranmır. Fayl JSON deyilsə, ona toxunulmur, yalnız xəbərdarlıq çıxır.
  - Geri qaytarmaq üçün bu qaydaları fayldan sil.
  - Artıq açıq olan agy sessiyası qaydaları yalnız yenidən başladılandan sonra görür.
- Əmrin çıxışında token görünmür. Tokenləri repoya və vault-a yazma.
- Rollar `agents.yaml`-da təyin olunur:

```yaml
agents:
  claude:
    roles: [planner, reviewer, backend]
    token: <gizli>
  agy:
    roles: [frontend]
    token: <gizli>
```

Rollar: `planner`, `reviewer`, `frontend`, `backend`. Agent yalnız öz roluna uyğun, ya da `owner` sahəsində adı yazılan tapşırığı götürə bilər.

---

## 5. Lövhədən istifadə

### 5.1 Ekranın hissələri
| Yer | Nə var |
|---|---|
| **Yuxarı panel** | Ev düyməsi (layihələr), lövhənin adı, repo seçimi (dropdown), workspace tabları (`+` yenisini açır, ad üzərində iki klik adı dəyişir), «n səni gözləyir» çipi, CLI-ların istifadə etiketləri, «n canlı» sayğacı, zəng (agentlərin sualları), tema (açıq/tünd), ayarlar |
| **Sol panel** | «Seçim» (V), agentlər (Shell, Claude Code, Antigravity, Codex, Orkestrator, «Bütün agentlər», öz əmrin) və alətlər (mətn, qeyd, checklist, fiqurlar, ox, veb, qələm, pozan) |
| **Sağ alət paneli** | Laylar, Fayllar, Sənədlər, Tapşırıqlar, Missiya xəritəsi, «Hamısını göstər», «Səliqəyə sal», «Lövhəni təmizlə», mini xəritə, qısayollar, zoom |
| **Aşağıda** | Əmr sətri (mikrofon, tarixçə) və hazır düymələr: «Yeni terminal», «Spawn 4», «Qrup», «Orkestrator», «Hamısını dayandır», «Davam et», «Hamısını bitir» |

### 5.2 Kartlar
- **Kart qoymaq:** sol paneldən agenti seç və lövhəyə klik et. Shift+klik bir neçə kart qoyur, Esc ləğv edir.
- **Status:** kartın başlığı çıxışa görə vəziyyəti göstərir: *işləyir*, *səni gözləyir* (sual və ya icazə), *hazır*, *bitib*.
- **Başlıq düymələri:** agent menyusu, böyüt, dublikat, yenidən başlat, bağla.
- **Ad:** ad üzərində iki klik və ya F2. Rola görə ad vermək olar («Backend», «Reviewer»).
- **Bərpa:** bitmiş agent kartında «Söhbəti davam et» düyməsi var: `claude`/`agy` üçün `--continue`, `codex` üçün `resume --last`.
- **YOLO:** ayarlarda açıqdırsa, yeni agentlər icazə soruşmadan başlayır: `claude` və `agy` `--dangerously-skip-permissions` ilə, `codex` `--dangerously-bypass-approvals-and-sandbox` ilə. Shell-ə təsir etmir. Default olaraq söndürülüdür, açanda təsdiq istənir.

### 5.3 Orkestrator, naqillər, qruplar
- Kartın yan nöqtəsindən orkestratora xətt çək və ya xətti kartın üstünə burax. Bağlamanı orkestratorun «Bağla» rejimi asanlaşdırır.
- Ctrl+G seçilmiş kartları qrupa salır. Qrupun rəngi və rolu olur.
- **«Səliqəyə sal»** hər orkestratoru ortaya, onun kartlarını ətrafına düzür.
- İşləyən agentə gedən naqildə elektrik animasiyası gedir. Əmr göndəriləndə naqil boyu işıq qaçır.

### 5.4 Əmr dili
Əmr sətrinə (Ctrl+K) və ya orkestrator kartına yazılır.

| Yazırsan | Nə olur |
|---|---|
| `mətn` | Sıra ilə: seçilmiş kartlara; yoxdursa workspace-in Main-inə; o da yoxdursa orkestratora bağlılara. Heç biri yoxdursa Main açılır və tapşırıq ona gedir ([§7](#7-əsas-agent-komandanı-özü-qurur)). Orkestrator kartına yazılan mətn isə yalnız ona bağlılara gedir. |
| `@ad mətn` | Yalnız o karta gedir. «claude 1» kartı `@claude-1` kimi yazılır. `@ad: mətn` də olur. |
| `ad: mətn`, `ad, mətn` | @-siz də yalnız o karta gedir (məs. `Main: işi böl`). |
| `shell-1 mətn`, `shell 2 mətn` | Adında rəqəm olan kart üçün iki nöqtə də lazım deyil. Rəqəmsiz və iki nöqtəsiz ad (`main bunu et`) adi mətn sayılır. |
| `@hamı mətn` (`@all`) | Workspace-dəki bütün canlı kartlara gedir |
| `spawn 2 codex` | 2 yeni codex kartı açır (ən çox 8) |
| `pause ad` / `resume ad` | Prosesi müvəqqəti saxlayır və ya davam etdirir |
| `kill ad` | Prosesi bitirir (təsdiq istəyir) |
| `pause hamı` / `resume hamı` / `kill hamı` | Eyni əmri workspace-dəki bütün kartlara verir |
| `status` | Kim işləyir, kim gözləyir, kim hazırdır |
| `kim bitirdi` (`who finished`) | Kim işini bitirib |
| `@ad handoff codex` | Kartın işini xülasə faylı ilə yeni agentə ötürür ([§8](#8-handoff-yaddaş-və-loop-lar)) |

Səhv yazılmış ad (P-44) heç yerə göndərilmir. Bu, `@shel-1 …`, `sheel-1: …` və ya `shel-1 …` kimi rəqəmli ad ola bilər. Komanda panelinin üstündə ««sheel-1» adlı kart yoxdur. Bunu nəzərdə tuturdun: @shell-1?» sətri çıxır. Ən yaxın ad redaktə məsafəsi ilə tapılır (`closest`). Düymələr:
- «Bəli, göndər»: əmri düzgün adla göndərir.
- «Düzəlt»: paneli düzgün adlı mətnlə doldurur, Enter ilə göndərilir.
- «Olduğu kimi göndər»: yalnız @-siz yazılmış adda çıxır, çünki o mətn adi cümlə də ola bilər (`Mail: …`). Mətni ad axtarmadan göndərir.
- ×, ya da yazmağa davam etmək sətri bağlayır.

Orkestrator kartında təklif toast kimi görünür. Kod: `web/src/commands.ts` (`guessCard`, `findCard`), `CommandBar.tsx` (`Guess`, `guess-row`).

### 5.5 Qısayollar
| Düymə | Nə edir |
|---|---|
| Təkər / boş yerdən sürüklə | Lövhəni sürüşdürür |
| Ctrl + təkər | Zoom |
| Shift + sürüklə | Bir neçə kartı seçir |
| Ctrl + A | Hamısını seçir |
| Delete | Seçiləni silir; canlı terminal üçün iki dəfə basmaq lazımdır |
| Ctrl + C / X / V | Seçiləni kopyalayır / kəsir / yapışdırır (§5.13) |
| Ctrl + D | Seçiləni dublikat edir, buferə toxunmur |
| Oxlar / Shift + oxlar | Seçiləni 1 px / 10 px tərpədir |
| Ctrl + Z / Ctrl + Shift + Z (Ctrl + Y) | Geri al / təkrarla |
| Ctrl + G | Seçilmiş kartları qrupa salır |
| F2 / ad üzərində iki klik | Adı dəyişir |
| Ctrl + K | Əmr sətrinə keçir (terminal fokusdadırsa, düymə terminala qalır) |
| Ctrl + Shift + C / V | Terminalda kopyala / yapışdır |
| Esc | Kart qoymağı ləğv edir |
| Ctrl + S | «Sənədlər»də qeydi saxlayır |
| N | Növbəti səni gözləyən konsola keçir, lazım olsa workspace-i də dəyişir. Fokus terminalda və ya sahədə olanda işləmir. |

Tam siyahını sağ paneldəki klaviatura düyməsi göstərir.

### 5.6 Panellər
| Panel | Nə edir |
|---|---|
| **Tapşırıqlar** (✓) | Canlı kanban: todo, in_progress, review, done. Tapşırığın mətnini açmaq, onu «Agentə ver» ilə karta göndərmək, review-dakı tapşırığı lövhədən qəbul və ya rədd etmək. Filtr: «bu workspace» və ya «hamısı». |
| **Missiya xəritəsi** | Orkestratorlar, qruplar və konsollar sxem kimi; axtarış, statusa görə filtr; klik inspektoru açır, iki klik karta fokuslanır ([§5.19](#519-missiya-xəritəsinin-inspektoru)) |
| **Laylar** | Node-ların siyahısı: gizlət/göstər, kilidlə, adı dəyiş |
| **Fayllar** | Layihə ağacı (yalnız oxumaq üçün), rəngli ön baxış, faylı lövhəyə sancmaq. Sirr kimi görünən fayllar (`.env`, açarlar) açılmır. |
| **Sənədlər** | Vault-un Markdown qeydləri: ağac, axtarış, `[[keçidlər]]` və «Geri», redaktə və Ctrl+S. Tapşırıqlar və jurnal yalnız oxunur. |
| **Tarixçə / thread** | Əmr sətrindəki `^` düyməsi: verilən əmrlər və agentlərin hesabatları, layihə üzrə son 500 |
| **Zəng** | Agentlərin sənə sualları. Variantlardan birini seç və ya öz cavabını yaz. Cavab agentin terminalına `[insan]: …` kimi yazılır. |

### 5.7 Lövhə alətləri
- **Mətn, qeyd, checklist:** başlıqlar, rəngli yapışqan qeydlər, işarələnən siyahılar.
- **Fiqurlar və ox:** düzbucaqlı, ellips, romb; ox iki node-u birləşdirir.
- **Qələm və pozan:** sərbəst çəkmək və silmək.
- **Şəkil:** faylı lövhəyə sürüklə və ya yapışdır (ən çox 10 MiB). Fayl `.pitwall/files/` qovluğuna yazılır.
- **Veb:** lövhədə səhifə, tablar və ünvan sətri ilə. `localhost` dev serverini canlı göstərmək üçündür.

### 5.8 Ayarlar
| Ayar | Nə edir |
|---|---|
| Yolo rejimi | Yeni agent kartları icazə soruşmadan başlayır ([§5.2](#52-kartlar)) |
| Səs dili | Mikrofonla yazmağın dili: `az-AZ`, `tr-TR`, `en-US`, `ru-RU`. Brauzerin Web Speech API-si lazımdır (Chrome, Edge). |
| Tema | Yuxarı paneldəki düymə: açıq və ya tünd |

Bu seçimlər brauzerin `localStorage`-ında `orch.*` açarları ilə saxlanılır.

### 5.9 Workspace-lər
- Hər tab ayrı workspace-dir: öz kartları və öz tapşırıqları var.
- Agent tapşırıq yaradanda tapşırıq agentin kartının workspace-inə bağlanır (`workspace:` sahəsi). `list_tasks` və `claim_task` default olaraq yalnız həmin workspace-in tapşırıqlarını görür. `list_tasks {workspace: "all"}` hamısını göstərir.
- İki workspace-i birləşdirmək olar: kartlar bir taba köçür.

### 5.10 Layihələr (repolar)
Pitwall bir neçə repo ilə işləyir. Hər repo-nun öz lövhəsi var.
- **Ev layihəsi** `pitwall serve`-in işə salındığı qovluqdur və `--board` faylını saxlayır. Onu bağlamaq olmur.
- **Ev ekranı** yuxarı paneldəki ev düyməsi ilə açılır. Esc onu bağlayır. Ekranda:
  - layihələr siyahısı: əvvəl ev, sonra son açılanlar (ən çox 20);
  - «Aç» və ya «Lövhəyə qayıt»;
  - «Bağla»: təsdiqdən sonra layihəni siyahıdan çıxarır və onun lövhəsindəki terminalları bitirir;
  - yeni qovluq üçün tam yol sahəsi.
- **Repo seçimi**: yuxarı paneldəki dropdown açıq repo-nu göstərir və başqasına keçirir. «Bütün layihələr…» ev ekranını açır.
- Açıq layihə bunları müəyyən edir:
  - yeni terminalların qovluğu;
  - «Fayllar» ağacı;
  - `/api/board` lövhəsi.
- Başqa repo-ya keçəndə lövhə əvvəl saxlanır, sonra səhifə yeni repo-nun lövhəsi ilə yenilənir. Köhnə repo-nun terminalları işləməyə davam edir.
- Yeni repo-nun lövhəsi boş açılır və qovluğun adını daşıyır.
- Başqa tabda başqa repo açılıbsa, köhnə səhifənin saxlaması `409` alır və səhifə yenilənir. Belə səhifə yeni repo-nun lövhəsinin üstünə yaza bilmir.
- Bütün layihələr üçün eyni olanlar: tapşırıqlar və vault (`--tasks`), şəkillər (`.pitwall/files/`) və agent kataloqu.
- Lövhə alətləri (MCP) açıq layihənin lövhəsində işləyir.

### 5.11 İstifadə
Yuxarı paneldə hər CLI üçün etiket var. Rəqəmlər CLI-ların öz lokal loglarından götürülür:

| CLI | Etiket | Log |
|---|---|---|
| Claude Code | Cari 5 saatlıq pəncərədəki tokenlər və «sıfırlanır HH:MM» (təxmini). Açıq pəncərə yoxdursa, bu günün tokenləri. | `~/.claude/projects/**/*.jsonl` |
| Codex | Logdakı əsas limitin faizi və «sıfırlanır …». Limit vaxtı keçibsə, bu günün tokenləri. | `~/.codex/sessions/**/*.jsonl` |
| agy | Bu günkü sorğuların sayı. Token sayı agy-nin logunda açıq formatda yoxdur. | `~/.gemini/antigravity-cli/history.jsonl` |

- Etiketə klikləyəndə «İstifadə» paneli açılır. Esc onu bağlayır. Panelin hissələri:
  - bu gün: hər CLI üçün token (giriş, çıxış, keşdən, keşə) və cavab sayı;
  - limitlər: Claude-un 5 saatlıq pəncərəsi, Codex-in limitləri;
  - qrafik: günə görə tokenlər, Claude və Codex üst-üstə; günün üstünə gələndə rəqəmləri görünür;
  - «Cədvəl kimi»: eyni rəqəmlər cədvəldə;
  - dövr: 7, 14 və ya 30 gün.
- Server yalnız rəqəmləri oxuyur və qaytarır, söhbətin mətni cavaba düşmür. Loglara yazmır.
- Claude Code eyni cavabı bir neçə sətirdə yazır. Hər cavab bir dəfə sayılır (`message.id` + `requestId`).
- Claude-un pəncərəsi təxminidir: blok ilk cavabın saatından başlayır və 5 saat davam edir.
- İlk oxuma logların həcmindən asılıdır (debug build-də ~700 MB üçün təxminən 4 san). Sonra fayllar keşdən oxunur, böyüyən logun yalnız yeni sətirləri oxunur. Etiketlər dəqiqədə bir yenilənir.
- Server logları `PITWALL_USAGE_HOME` qovluğundan, o verilməyibsə `HOME`-dan tapır. e2e testləri boş qovluq verir, real loglar oxunmur.

### 5.12 «Səni gözləyir»
- Sual və ya icazə gözləyən konsol varsa, yuxarı paneldə «n səni gözləyir» çipi görünür. Belə konsolu olan workspace tabında sarı nöqtə var.
- Çipə klik və ya N düyməsi növbəti gözləyən konsola keçir. Sıra: workspace-lərin sırası, sonra yuxarıdan aşağı və soldan sağa. Lazım olsa workspace dəyişir, kart seçilir, kamera ona yönəlir və kursor terminala keçir.
- Aktiv workspace-də kart statusunu özü bilir (`status.ts`-dəki nümunələr).
- Başqa workspace-lərin kartları göstərilmir. Onların sakit sessiyalarının ekranı 2 saniyədən bir `GET /api/sessions/{id}/screen` ilə oxunur və eyni nümunələrlə yoxlanılır. Cavab veriləndən sonra sayğac konsol yenidən sakitləşəndə yenilənir.

### 5.13 Kopyalamaq və yapışdırmaq
- Ctrl + C seçilmiş node-ları yaddaşa götürür: kartları, qeydləri, şəkilləri, qrupları. Qrup öz kartları ilə gedir. Seçilənlər arasındakı naqillər və oxlar da götürülür.
- Ctrl + V onları aktiv workspace-ə yapışdırır. Hər yapışdırma əvvəlkindən 32 px aşağı-sağa düşür, yapışdırılanlar seçili olur.
- Yapışdırılan terminal öz yeni sessiyası ilə başlayır və yeni nömrəli ad alır («shell 3»). Lider yalnız o da kopyalanıbsa saxlanır. Başlamayan terminal buraxılır, səbəbi bildirişdə görünür.
- Ctrl + X kopyalayıb silir. Canlı terminal üçün Delete kimi iki dəfə basmaq lazımdır. Kəsilən qrup kartları ilə birlikdə gedir (Delete isə yalnız çərçivəni silir).
- Ctrl + D seçilənin dublikatını yaradır, bufer dəyişmir.
- Oxlar seçilmişi 1 px, Shift ilə 10 px tərpədir. Kilidli node tərpənmir. Ardıcıl basmalar bir geri alma addımıdır.
- Fokus terminalda və ya sahədədirsə, bu düymələr onlarındır. Səhifədə mətn seçilibsə, Ctrl + C mətni kopyalayır.
- Bufer səhifənin yaddaşındadır: yeniləmədən və başqa tabdan sonra yoxdur. Kopyalamada sistem buferinə `orch:nodes` yazılır. Sonra şəkil kopyalansa, Ctrl + V şəkli qoyur.

### 5.14 Düzləmə xətləri
- Node sürüklənəndə onun qutusu eyni workspace-in görünən digər node-ları ilə müqayisə olunur. Kənarlar kənarlarla (sol və ya sağ), mərkəzlər mərkəzlərlə tutuşdurulur, həm x, həm y üzrə.
- Fərq ekranda 3 px-dən azdırsa (amma yarım tor addımından, 3.5 px-dən çox deyil), iki node-u əhatə edən nazik xətt görünür: kənar üçün bütöv, mərkəz üçün qırıq xətt. Xətt istənilən zoom-da 1 piksel qalınlığındadır.
- Node xəttə çəkilmir: xətlər yalnız göstərilir, node 8 px-lik tora görə yerləşir.
- Bir neçə seçilmiş node birlikdə sürüklənəndə onların ümumi qutusu müqayisə olunur. Qrupun içindəki kart öz qrupu ilə tutuşdurulmur.
- Buraxanda xətlər itir. Kod: `web/src/components/Guides.tsx` (`guidesFor`, `AlignGuides`).
- Xətlər kartın lövhədəki həqiqi yerinə görə hesablanır (§5.23).

### 5.15 Sağ klik menyusu
- Boş yerə sağ klik kursorun ətrafında dairəvi menyu açır. Düymələr: son seçilən agent, Qeyd, Şəkil, Veb, Fiqur, Yapışdır, Qrup. Üzərinə gəlinən düymənin adı mərkəzdə görünür.
- Əməl kliklənən nöqtədə yerinə yetirilir: agent, qeyd, fiqur və veb kartı orada yaranır, şəkillər orada düzülür, yapışdırılan kopyanın sol üst küncü oraya düşür.
- Yapışdır bufer boşkən sönükdür. Qrup seçilmiş kart yoxdursa sönükdür, varsa onları qruplaşdırır.
- Node-a sağ klik siyahı açır: Dublikat, Kopyala, Önə gətir, Main et (agent kartında, Main deyilsə), Sil. İşləyən terminalda Sil yoxdur. Bir neçə seçilmiş node-da əməl hamısına aiddir.
- Önə gətir node-u, qrupdursa kartları ilə birlikdə, digərlərinin üstünə qoyur və bu sıra lövhə faylında qalır.
- Terminalın içində sağ klik terminalın özünündür. Esc, kənara klik, təkər və seçim menyunu bağlayır. Açılış pillə-pillə animasiyalıdır, «hərəkəti azalt» ayarında animasiya yoxdur.
- Kod: `web/src/components/ContextMenu.tsx` (`RadialMenu`, `NodeMenu`).

### 5.16 Çıxış görüntüləyicisi
- Terminala hər göndəriş xterm buferində işarə (marker) qoyur. Lövhədən gələn göndəriş (`api.input`: komanda paneli, @ad, Main, Cavab ver) işarəni mətn getməzdən əvvəl qoyur. Terminalda yazılan Enter də işarə qoyur.
- Çıxış dayananda kart yoxlayır. İşarədən sonra 12 və ya daha çox sətir varsa (`LONG_LINES`), ya da cavab 20 saniyədən uzun çəkibsə (`LONG_MS`), kartın sağ altında «Çıxışı gör» düyməsi çıxır. Düymə növbəti göndərişə qədər qalır.
- Görüntüləyicidə işarədən sonrakı mətn olur. Bükülmüş sətirlər birləşdirilir, TUI çərçivə simvolları və sondakı giriş qutusu ilə prompt atılır (`cleanOutput`). Başlıqda kartın adı və sətir sayı yazılır.
- Kopyala sistem buferinə yazır. «.md saxla» `<ad>-<tarix>-<saat>.md` faylını yükləyir: başlıq, vaxt və mətn kod blokunda.
- «Cavab ver» mətni terminala yazır (mətn, sonra Enter), görüntüləyici bağlanır və düymə itir. Ctrl+Enter də göndərir. Esc və fona klik bağlayır.
- Kod: `web/src/output.ts` (`markSent`, `cleanOutput`, `asMarkdown`), `web/src/components/OutputViewer.tsx`, `TerminalCard.tsx` (`readAnswer`).

### 5.17 Əmr gözləməsi
- Lövhədən gedən əmrin (komanda paneli, @ad, hamısına, orkestrator, qeyd faktları) hədəfi «səni gözləyir» halındadırsa, əmr suala yazılmır, saxlanır. Toast bunu deyir. Kartın altında «Əmr gözləyir: … · sual bitəndə gedəcək» zolağı və «Ləğv et» düyməsi görünür.
- Suala cavab kimi görünən qısa mətn (menyu nömrəsi, `y`/`n`, `yes`/`no`, `hə`/`yox`, `bəli`/`xeyr`, `ok`) saxlanmır, dərhal gedir (`isAnswer`), ona görə suala lövhədən də cavab vermək olur.
- Sual bitəndə əmrlər gəldiyi sıra ilə göndərilir. Sual bitmiş sayılır, əgər «gözləyir» halı 1.5 s ərzində qayıtmırsa (`CLEAR_MS`). Göndərilmə toast ilə bildirilir.
- 15 dəqiqə keçsə (`HOLD_MS`), əmr toast ilə ləğv olunur. Sessiya bağlanarsa da ləğv olunur. Testlər gözləməni `localStorage['orch.holdMs']` ilə qısaldır.
- Bu səhifənin indicə başlatdığı terminal (hələ siyahıda yox, soketi açılmayıb, ya da hələ çap edir) 10 s-yə qədər gözlənilir (`START_MS`). Toast «… başlayır: əmr hazır olanda gedəcək» deyir, sonra əmr gedir, «işləmir» deyilmir.
- Kod: `web/src/held.ts`, `App.tsx` (`send`, `isStarting`, buraxma döngüsü), `TerminalCard.tsx` (`card-held`).

### 5.18 Agent loqoları və böyük kartda oxunaqlılıq
- Claude Code, Codex, Antigravity və Gemini öz rəsmi işarələri ilə, öz rənglərində görünür:
  - Claude: narıncı ulduz, `#D97757`;
  - Codex: bənövşəyidən göyə keçən bulud;
  - Antigravity: Google-un dörd rəngində tağ;
  - Gemini: dördguşəli ulduz.
- Loqolar sol paneldə, spawn panelində, kart başlığında, menyularda və Mission Map-də düymənin ortasında durur. Shell və digər agentlər lucide ikonu ilə qalır.
- İşarələr lucide ikonu ilə eyni props-u qəbul edir (`AgentIcon`). Tam ölçülü işarə optik olaraq böyük göründüyü üçün 0.92 miqyasla çəkilir.
- Yol məlumatı: Claude və Gemini Simple Icons-dan (CC0), Codex və Antigravity Lobe Icons-dan (MIT). İşarələr sahiblərinin əmtəə nişanlarıdır və yalnız kartda hansı alətin işlədiyini göstərmək üçündür.
- Terminal şrifti kartın enindən asılıdır (`typeFor`). Adi kartda 13 px olur. Kart genişləndikcə şrift təxminən 96 sütun saxlayacaq qədər böyüyür, ən çox 32 px-ə qədər. Məsələn, 2112 px enli kartda şrift 32 px olur və sətirdə təxminən 109 sütun sığır. Beləliklə böyük kart uzaq zoom-da da yüzlərlə xırda sütun göstərmir.
- Kartın başlığı, alt zolaqları və «Çıxışı gör» düyməsi də eyni nisbətlə böyüyür (`--card-scale`, CSS `zoom`).
- Kod: `web/src/logos.tsx`, `web/src/agents.ts`, `TerminalCard.tsx` (`typeFor`).

### 5.19 Missiya xəritəsinin inspektoru
- Xəritənin başında axtarış sahəsi var. O, konsolları ad və agent üzrə süzür (`shell`, `claude code`); hərflər Azərbaycan qaydası ilə kiçildilir. Uyğun konsol yoxdursa, bunu deyir. Esc axtarışı təmizləyir.
- Sətrə bir klik kameranı tərpətmir: sətir seçilir və panelin altında inspektor açılır. İnspektorda bunlar var:
  - **Status:** HAZIR, İŞLƏYİR, SƏNİ GÖZLƏYİR və s.
  - **Cari iş:** bu agentin (`claimed_by`) `in_progress` tapşırıqları. Siyahı 5 s-dən bir yenilənir. Shell üçün «Adi terminal» yazılır.
  - **Vaxt:** başlama saatı, nə qədərdir işlədiyi və son çıxışdan nə qədər keçdiyi.
  - **Son əmr:** lövhənin bu sessiyaya yazdığı son mətn və vaxtı (`output.ts` `noteSent`/`lastSent`, `api.input`-dan).
  - **Ekran:** son 5 sətir, `api.screen` ilə 2 s-dən bir yenilənir.
  - **«Karta keç»** düyməsi.
- İki klik və ya «Karta keç» kartı kadra gətirir. Esc və × inspektoru bağlayır.
- Kod: `web/src/components/MissionMap.tsx` (`Inspector`).

### 5.20 Yeniləmədən əvvəlki son dəyişiklik itmir
- Lövhə dəyişiklikdən 400 ms sonra `PUT /api/board` ilə saxlanır. Səhifə bağlananda (`pagehide`) göndərilməmiş mətn keepalive ilə göndərilir.
- Əvvəl iki halda son dəyişiklik itirdi:
  - yolda olan adi PUT naviqasiya ilə kəsilirdi;
  - keepalive PUT yeni səhifənin `GET /api/board` sorğusundan gec çatırdı.
- İndi səhifə serverin təsdiqləmədiyi lövhəni bu tabın `sessionStorage`-ində saxlayır (`orch.unsaved`: layihə qovluğu, mətn, vaxt):
  - `pagehide`-da göndərilməmiş və ya yolda olan mətn yenidən keepalive ilə göndərilir və yazılır;
  - növbəti yükləmədə yazı eyni layihənindirsə, 15 s-dən təzədirsə və serverdəki lövhədən fərqlidirsə, lövhə ondan qurulur və yenidən saxlanır. Toast «Son dəyişiklik bərpa olundu» deyir;
  - uğurlu saxlamadan sonra yazı silinir. Hər yazı bir dəfə təklif olunur.
- Köhnə yazı (başqa tab sonra saxlamış ola bilər) və başqa layihənin yazısı nəzərə alınmır.
- Yazı dəyişikliyin edildiyi lövhə versiyasını da saxlayır (§5.22). Server artıq başqa versiyadadırsa, yazı bərpa olunmur: başqa səhifə arada saxlayıb və onun dəyişikliyinin üstünə yazılmamalıdır.
- Kod: `web/src/unsaved.ts`, `App.tsx` (`load`, `flush`).

### 5.21 Alətlərin tək düymələri
| Düymə | Nə edir |
|---|---|
| V | Seçim: yerləşdirmə, qələm və pozan ləğv olunur. Sol panelin başındakı «Seçim» düyməsi yanır. |
| T | Son işlədilən agentin kartını yerləşdirməyə başlayır, sonra lövhəyə klik etmək lazımdır. |
| P | Qələm. |
| E | Pozan. |
| X | Missiya xəritəsini açır və ya bağlayır. |

- Ctrl, Alt, Shift və ya Meta ilə basılanda, təkrarlanan basışda, həmçinin terminalda, komanda sətrində və istənilən yazı sahəsində düymələr işləmir: hərf olduğu kimi yazılır.
- Hərflər düymələrin ipucunda görünür, məsələn «Qələm — … · P». T son agentin düyməsində göstərilir. Hərflər Qısayollar siyahısında da var.
- Qısayollar paneli alət panelinin ortasına bağlanır və ekrandan hündür olmur: üst zolaqla komanda sətri arasında qalır, uzun siyahı sürüşür.
- Kod: `App.tsx` (tək düymə effekti), `SpawnPanel.tsx` (`TOOL_KEYS`, «Seçim»), `Controls.tsx` (`SHORTCUTS`).

### 5.22 Bir lövhə iki tabda (S-67)
Əvvəl eyni lövhə iki tabda açıq olanda son yazan qalib gəlirdi: bir tabın dəyişikliyi o birinin saxlaması ilə səssizcə silinirdi. İndi:
- **Versiya.** Server lövhəni `ETag` başlığı ilə verir: faylın hash-ı, fayl yoxdursa `"none"`. Hər uğurlu `PUT` yeni `ETag` qaytarır.
- **Şərtli saxlama.** Səhifə son bildiyi versiyanı `If-Match` ilə göndərir. Server o vaxtdan başqa versiyaya keçibsə, `412` qaytarır və heç nə yazmır. `If-Match` olmayan (və ya `*`) saxlama əvvəlki kimi yazılır.
- **Ardıcıllıq.** Səhifə saxlamaları bir-bir göndərir: ikincisi birincinin cavabını, yəni yeni versiyanı gözləyir.
- **Toqquşma zolağı.** `412` gələndə yuxarıda zolaq çıxır: «Lövhə başqa tabda dəyişib. Sənin son dəyişikliyin hələ saxlanmayıb.» Seçim edilənə qədər səhifə heç nə göndərmir.
  - **«Yenilə»** serverdəki lövhəni götürür. Bu səhifənin açıq iş sahəsi və hər iş sahəsinin kamerası qalır.
  - **«Mənimkini saxla»** bu səhifənin lövhəsini `If-Match`-siz yazır. Bundan sonra o biri səhifə köhnə versiyada qalır və növbəti dəyişikliyində o da soruşur.
- **Eyni brauzerin tabları** `BroadcastChannel` (`pitwall.board`) ilə bir-birinə «saxladım, versiya budur» deyir. Göndərilməmiş dəyişikliyi olmayan tab serverdəki lövhəni sakitcə götürür, soruşmur. Belə tabda dəyişiklik əl ilə yeniləmədən görünür.
- Başqa layihə açılıbsa (`409`), səhifə əvvəlki kimi yenilənir.
- Kod: `crates/pitwall-server/src/lib.rs` (`board_version`, `read_board`, `write_board`), `web/src/api.ts` (`board`, `saveBoard`), `App.tsx` (`saveNow`, `flush`, `adopt`, `keepMine`, kanal), `web/src/unsaved.ts`. Yoxlama: `tests/projects.rs` (`a_save_over_a_newer_board_is_refused`), `web/e2e/twotabs.mjs`.

### 5.23 Sürüklənən kart göstəricinin altında qalır (S-40)
- Sürükləmə göstərici 3 px getdikdən sonra başlayır (`nodeDragThreshold`). Buna görə klik və ya kiçik titrəmə kartı tərpətmir.
- Əvvəl xyflow məsafəni sürükləmənin başladığı andan sayırdı. Kart həmin 3 px qədər geri qalırdı. Sürətli hərəkətdə ilk hərəkət hadisəsi artıq uzaqda olduğu üçün kart heç tərpənmirdi: məsələn, bir hadisədə 270 px.
- İndi məsafə basılan nöqtədən sayılır: mövqe = başlanğıc + (göstərici − basılan nöqtə).
  - Basılan kart 8 px-lik tora oturur. Birlikdə sürüklənən digər kartlar ondan olan məsafələrini saxlayır.
  - Qrupdakı kartda tor lövhəyə görə tətbiq olunur, qrupa görə yox.
- Kart göstəricinin öz hərəkəti ilə yerini dəyişir. xyflow-un dəyişikliyi gəlməsə də kart bir tor addımı belə geri qalmır. xyflow-un öz mövqe dəyişiklikləri basılan nöqtəyə görə düzəldilir.
- Kod: `App.tsx` (`placeDragged`, `followPointer`, `onNodeDragStart`, `onNodesChange`). Yoxlama: `web/e2e/follow.mjs`. Düzəliş söndürüləndə sürətli hərəkətdə kart 200,160-da qalır və test düşür.

---

## 6. Tapşırıqlar və protokol

### Status keçidləri
```
todo ──claim_task──▶ in_progress ──finish_task──▶ review ──review_task(approve)──▶ done
  ▲                                                  │
  └──────────────── review_task(reject, qeyd) ◀──────┘
```
- Hər keçid günün jurnal faylına (`obsidian/Jurnal/<YYYY-MM-DD>.md`, «Agent qeydləri» bölməsinə) avtomatik yazılır.
- Agent öz işini review edə bilməz. Agentin işini insan lövhədən və ya `reviewer` rollu başqa agent qəbul edir.

### Tapşırıq faylı
```markdown
---
id: T-053
title: "Qısa ad"
status: todo
role: frontend            # planner | reviewer | frontend | backend
owner: claude             # istəyə görə: bu agentə aid
claimed_by:               # götürən agent
files: ["web/src/App.tsx"] # agent yalnız bu yollara yazır
depends_on: [T-052]
workspace: ws-1           # istəyə görə
created: 2026-12-15
updated: 2026-12-15
tags: [tapşırıq]
---
## Tapşırıq
## Meyar
- [ ] yoxlanıla bilən meyar
## Kontekst
## Nəticə
## Review
```

**Qaydalar**
- `pitwall serve` işləyəndə `obsidian/Tapşırıqlar/` fayllarını əllə redaktə etmə: ora yalnız server yazır.
- Agent yalnız götürdüyü tapşırığın `files` siyahısındakı yollara yazır.
- Ətraflı qaydalar: `AGENTS.md` və `obsidian/Proses/Agent protokolu.md`.

### İnsan agentə nə deyir
| Deyirsən | Agent nə edir |
|---|---|
| «növbəti tapşırığını götür» | `claim_task` (id-siz), işləyir, sonra `finish_task` |
| «T-012-ni götür» | `claim_task {id}`, işləyir, sonra `finish_task` |
| «review-ları yoxla» | `list_tasks {status: review}`, sonra `review_task` |
| «… üçün tapşırıqlar yarat» | `create_task` |

---

## 7. Əsas agent: komandanı özü qurur
Lövhə açıq olanda MCP serveri agentlərə tapşırıq alətlərindən əlavə **lövhə alətləri** də verir ([§12](#12-mcp-alətləri)). Bu alətlərlə bir agent (məsələn, `claude`) komandaya rəhbərlik edir.

**Main: tapşırığı əmr sətrinə yaz**
- Kart seçilməyibsə və workspace-də Main yoxdursa, əmr sətrinə yazılan tapşırıq «Main» kartını açır. Main Claude Code-dur və `--dangerously-skip-permissions` ilə, yəni icazə soruşmadan işləyir. Kartın başlığında MAIN nişanı olur.
- Main hazır olanda tapşırıq ona qısa təlimatla yazılır: işi təkbaşına görmə, hissələrə böl, hər hissə üçün `spawn_agent` ilə rol adlı agent aç, onları izlə, nəticəni birləşdir və yekun yaz.
- Sonrakı mətnlər eyni Main-ə təlimatsız gedir. Kart seçilibsə, mətn seçilmiş karta gedir. Main dayanıbsa, lövhə onu göstərir və «Yenidən başlat» istəyir.
- Main-in `spawn_agent` ilə açdığı agentlər də icazə soruşmadan açılır, lövhədəki YOLO sönük olsa belə. Bunu yalnız `yolo: false` dəyişir. Adi lider üçün qayda əvvəlki kimidir: icazəsiz işləmə yalnız YOLO açıq olanda.
- `board_status` Main-ə rolunu və bu qaydanı deyir. Bayraq lövhə faylında `orch.main: true` kimi saxlanır.
- Main-in alt-agent aça bilməsi üçün Claude Code lövhə alətlərinə qoşulmalıdır: `pitwall connect claude --apply`. Alətlər yoxdursa, Main təlimata görə bunu dərhal deyir.

**Tipik axın**
1. Sən lider agentə plan və ya `.md` faylı verirsən.
2. Agent anlamadığını zəng ilə soruşur (`ask_human`).
3. Agent tapşırıqları yaradır (`create_task`), sonra komandanı açır (`spawn_agent`). Yeni kartlar rola görə adlanır, liderə naqillə bağlanır və səliqəyə düzülür.
4. İş naqillər boyu gedir: işçilər liderə hesabat verir, lider onlara yazır (`send_message`) və ekranlarını oxuyur (`read_terminal`).
5. İcazə və istiqamət lazım olanda lider qərar verir, ya da səndən soruşur. Sən bir agentlə danışırsan, qalanını o idarə edir.
6. Lider dev serveri lövhədə göstərə (`open_web`) və bitən agenti dayandıra bilər (`stop_agent`).

**Şərtlər**
- 7777 səhifəsi brauzerdə açıq olmalıdır, çünki lövhə alətlərini səhifə yerinə yetirir.
- Lider agent `pitwall connect claude --apply` ilə qoşulmalıdır (sessiya başlığı üçün).
- Alətlər yalnız agentin öz workspace-ində işləyir. Agent öz kartını dayandıra bilməz.

---

## 8. Handoff, Yaddaş və Loop-lar
**Handoff:** `@backend handoff codex`
1. Köhnə agentdən vəziyyəti (nə edilib, nə qalıb, hansı fayllar) `.pitwall/handoff/<ad>-<kod>.md` faylına yazması istənir. Fayl layihənin işçi qovluğundadır.
2. Fayl yazılıb sabitləşəndə həmin orkestratorda yeni agent açılır, adı rola görədir («Backend 2»).
3. Yeni agentə faylı oxuyub işi davam etdirmək deyilir.

Fayl 10 dəqiqəyə yazılmasa, ötürmə dayanır və bu barədə bildiriş çıxır.

**Yaddaş:** `obsidian/Yaddaş.md` repo haqqında agentlərin bilməli olduğu faktlardır.
- «Sənədlər»də qeydi aç, lövhədə konsolları seç və kağız təyyarə düyməsini («Konsollara göndər») bas.
- Faktlar bir sətir kimi (`[Pitwall yaddaş · Yaddaş]: …`) yalnız seçilmiş konsollara gedir. Seçim yoxdursa, heç nə göndərilmir.
- Diqqət: adi shell kartında bu sətir əmr kimi işləyir. Faktları agent kartlarına göndər.

**Loop-lar:** konsola eyni əmri təkrar-təkrar yazmaq. Məsələn, testlər keçənə qədər agentə «testləri işlət və düzəlt» demək.
1. Lövhədə bir konsolu seç. Kartın üstündə **«Loop»** düyməsi çıxır.
2. Formanı doldur:
   - **Əmr:** bir sətir; mətn yazılır, sonra Enter basılır.
   - **Nə vaxt:**
     - *hər N saniyədən bir*: ilk dəfə dərhal;
     - *konsol boşalanda*: konsol işləyib 2,5 saniyə sakitləşəndə;
     - *çıxışda mətn görünəndə*: son göndərişdən sonra verilən mətn çıxışda görünəndə.
   - **Məqsəd** (istəyə görə): bu mətn çıxışda görünəndə loop dayanır, məsələn `0 failed`. Məqsəd mətni əmrin özündə olmasın, yoxsa əmrin əks-sədası onu dərhal dayandırar.
   - **Limit:** say limiti və ya dəqiqə ilə vaxt limiti. Ən azı biri məcburidir, limitsiz loop olmur.
3. «Başlat» bas. Kartın üstündə çip görünür: tətik, `run/limit` və «Dayandır».
4. Loop bitəndə çip səbəbini deyir: *məqsədə çatdı*, *say limiti doldu*, *vaxt limiti doldu*, *konsol bitdi* və ya *dayandırıldı*. «×» çipi gizlədir.

Loop-u server işlədir: səhifə bağlı olanda da davam edir. Server yenidən başlayanda isə loop-lar itir.

**Limitlər**
- say ≤ 1000, vaxt ≤ 24 saat;
- eyni anda ≤ 32 loop;
- əmr ≤ 4000 bayt; tətik və məqsəd mətni ≤ 200 bayt.

---

## 9. Arxitektura
```
 Brauzer (React + @xyflow/react + xterm)
   │  HTTP /api/*      WebSocket /ws/term      long-poll /api/desk
   ▼
 pitwall-server (axum, tokio) ── 127.0.0.1:7777
   ├─ pitwall-pty   ─ PTY sessiyaları: shell, claude, agy, codex (vt100 ekran)
   ├─ pitwall-mcp   ─ /mcp: tapşırıq alətləri + lövhə alətləri (rmcp, streamable HTTP)
   │                 ▲ Authorization: Bearer <token>, X-Pitwall-Session
   │                 └─ agent CLI-ları (lövhədəki terminallardan)
   ├─ pitwall-core  ─ tapşırıq modeli, status keçidləri, vault (Markdown + frontmatter), jurnal
   └─ fayllar    ─ .pitwall/board.canvas, .pitwall/files/, obsidian/
```

| Crate | Məsuliyyəti |
|---|---|
| `pitwall-core` | `Meta`, `Status`, `Role`, keçid qaydaları, `Vault` (atomik yazı, jurnal sətri) |
| `pitwall-pty` | Terminal prosesləri, ölçü, siqnallar (`INT`, `STOP`, `CONT`), ekranın mətni |
| `pitwall-mcp` | MCP alətləri, token yoxlaması, rollara görə icazə, workspace filtri, `Board` trait-i |
| `pitwall-server` | HTTP/WS marşrutları, same-origin qoruması, `DeskBoard`, loop-lar (`loops.rs`), layihələr (`projects.rs`), istifadə (`usage.rs`), «Sənədlər» (`tree.rs`), statik `web/dist` |
| `pitwall-cli` | `pitwall serve`, `pitwall connect`, `pitwall token` |
| `web/` | Lövhə: kartlar, naqillər, panellər, əmr dili, Playwright e2e |

**Lövhə aləti necə işləyir**
1. Agent MCP alətini çağırır (məs. `spawn_agent`).
2. `pitwall-mcp` onu `Board` trait-i ilə serverin `DeskBoard`-una ötürür.
3. Açıq səhifə `/api/desk`-i long-poll ilə gözləyir, sorğunu götürür və lövhədə yerinə yetirir (kart açır, mesaj yazır…).
4. Səhifə cavabı `POST /api/desk/{id}` ilə qaytarır, server də onu agentə verir.
5. Səhifə açıq deyilsə, alət «board is not open in a browser» cavabı verir.

---

## 10. Fayllar və konfiqurasiya
| Yol | Nədir |
|---|---|
| `~/.config/pitwall/agents.yaml` | Agent tokenləri və rolları (`600`). Repoya düşmür. |
| `.pitwall/board.canvas` | Lövhənin vəziyyəti (JSON Canvas): kartlar, naqillər, qruplar, workspace-lər |
| `.pitwall/files/` | Lövhəyə qoyulan şəkillər |
| `.pitwall/projects.json` | Layihələr siyahısı və açıq layihə; server yenidən başlayanda qalır |
| `.pitwall/boards/` | Ev layihəsindən başqa repo-ların lövhələri (`<qovluq>-<hash>.canvas`) |
| `.pitwall/handoff/` | Handoff xülasələri |
| `obsidian/Tapşırıqlar/` | Tapşırıqlar; yalnız server yazır |
| `obsidian/Jurnal/` | Günlük jurnal; status keçidlərini server yazır |
| `obsidian/Plan/` | Plan, `Qərarlar.md` (D-XXX), `Açıq suallar.md` (Q-XXX) |
| `obsidian/Yaddaş.md` | Agentlər üçün repo faktları |
| `AGENTS.md`, `CLAUDE.md` | Agentlər üçün təlimat |
| Brauzer `localStorage`, `orch.*` | Tema, YOLO, səs dili, açıq panel, tapşırıq filtri, presetlər, suallar |

### 10.1 Köhnə ad: Orch (D-012)
Layihə əvvəl Orch adlanırdı. Adı dəyişəndə mövcud qoşulmalar qırılmasın deyə köhnə ad işləməyə davam edir:

| Köhnə | Yeni | Necə işləyir |
|---|---|---|
| `orch` əmri | `pitwall` | `orch` eyni proqramdır, eyni əmrləri işlədir. `serve`-də stderr-ə «orch is now called pitwall» yazır. `orch connect` ilə yazılmış agent ayarları da işləyir. |
| `.orch/` | `.pitwall/` | `--board` verilməyibsə və `.pitwall/` yoxdursa, `.orch/` ilk başlanğıcda `.pitwall/`-a kopyalanır. Köhnə qovluq yerində qalır. |
| `~/.config/orch/agents.yaml` | `~/.config/pitwall/agents.yaml` | Yalnız köhnə fayl varsa, olduğu yerdə işlədilir. Tokenlər dəyişmir. |
| `ORCH_SESSION` | `PITWALL_SESSION` | Hər terminal ikisini də alır. |
| `X-Orch-Session` | `X-Pitwall-Session` | Server ikisini də qəbul edir. Yeni başlıq açılmamış gəlsə (`${PITWALL_SESSION}`), köhnəsinə baxılır. |
| `ORCH_TOKEN` | `PITWALL_TOKEN` | `pitwall connect` yenisini göstərir. Köhnə adla qurulmuş agentlərdə dəyişən öz adı ilə qalır. |
| `ORCH_USAGE_HOME` | `PITWALL_USAGE_HOME` | Əvvəl yenisi, sonra köhnəsi oxunur. |
| `orch_…` tokenləri | `pitwall_…` | Yeni tokenlər `pitwall_` ilə başlayır. Köhnələri işləməyə davam edir. |

Lövhə faylındakı `orch` açarı (JSON Canvas sahələri) və brauzerdəki `orch.*` açarları dəyişmir: lövhələr və ayarlar itmir.

---

## 11. HTTP API
Bütün `/api/*` marşrutları və `/ws/term` yalnız lövhənin öz səhifəsindən (same-origin) qəbul olunur. Başqa saytdan gələn sorğu `403` alır.

| Metod və yol | Nə edir |
|---|---|
| `GET /api/agents` | Agent kataloqu: `PATH`-da tapılan CLI-lar, öz əmrlər |
| `GET /api/sessions` · `POST /api/sessions` | Terminal sessiyaları; yenisi `{agent, cols, rows, cwd, yolo, resume}` ilə açılır |
| `DELETE /api/sessions/{id}` | Sessiyanı bağlayır |
| `POST /api/sessions/{id}/input` | Terminala mətn yazır, istəyə görə Enter də basır |
| `POST /api/sessions/{id}/signal` | Siqnal: `INT`, `STOP`, `CONT` |
| `GET /api/sessions/{id}/screen?lines=` | Ekranın son sətirləri mətn kimi: `{id, text}`. `lines` 1–60, default 12. |
| `GET /ws/term?…` | Terminalın WebSocket axını |
| `GET /api/board` · `PUT /api/board?project=` | Açıq layihənin lövhəsi, versiyası `ETag`-dədir. `PUT` `If-Match` ilə gəlib versiya dəyişibsə, `412` alır (§5.22). `project` açıq layihə deyilsə, `PUT` `409` alır. |
| `GET /api/usage?days=` | CLI-ların istifadəsi, `days` 1–90, default 14. `{since_ms, now_ms, agents: [{agent, tokens, found, hours: [{h, input, output, cache_read, cache_write, messages}], window?, limits?}]}` |
| `GET /api/projects` | `{current, projects}`: açıq layihə və siyahı, ev birinci (`home: true`) |
| `POST /api/projects/open` | `{path}`: tam yolla qovluğu açır. Nisbi və ya olmayan yol üçün `400`. |
| `DELETE /api/projects?path=&end=true` | Layihəni siyahıdan çıxarır. `end=true` olanda onun lövhəsindəki terminallar da bitir (`{ended, current}`). Ev üçün `400`, siyahıda olmayan üçün `404`. |
| `POST /api/files` · `GET /api/files/{name}` | Şəkil yükləmək (≤10 MiB) və oxumaq |
| `GET /api/fs/list?path=` · `GET /api/fs/read?path=` | Layihə faylları, yalnız oxumaq üçün (sirlər gizlədilir, ≤512 KiB) |
| `GET /api/tasks` · `GET /api/tasks/{id}` | Tapşırıqlar |
| `POST /api/tasks/{id}/review` | İnsanın qəbulu və ya rəddi (lövhədən) |
| `GET /api/docs` | Vault-un `.md` qeydləri. Vault yoxdursa `{off: true}` qaytarır. |
| `GET /api/docs/note?path=` | Qeyd: `{text, version, readonly}` |
| `PUT /api/docs/note` | `{path, text, version}`. Versiya dəyişibsə `409`, yalnız oxunan qovluq üçün `403`. |
| `GET /api/loops` | Loop-lar: `{id, session, text, trigger, goal, max_runs, max_secs, runs, state, reason}` |
| `POST /api/loops` | Yeni loop: `{session, text, trigger, goal?, max_runs?, max_secs?}`. `trigger`: `{kind: "every", secs}`, `{kind: "idle"}` və ya `{kind: "output", text}`. Limit yoxdursa `400`, konsol yoxdursa `404`. |
| `DELETE /api/loops/{id}` | Loop-u dayandırır (`204`). Artıq yazılmış sətir Enter-ini alır. |
| `GET /api/desk` · `POST /api/desk/{id}` | Lövhə alətlərinin növbəsi (səhifə üçün) |
| `/mcp` | MCP serveri (agentlər üçün, `Bearer` token ilə) |

---

## 12. MCP alətləri
**Tapşırıq alətləri** həmişə var:

| Alət | Nə edir |
|---|---|
| `list_tasks {status?, role?, owner?, workspace?}` | Tapşırıqlar, hər biri bir sətirdə: `ID status role kim — ad`. `workspace: "all"` bütün workspace-ləri göstərir. |
| `get_task {id}` | Tapşırığın tam mətni |
| `create_task {title, role, task, criteria, files, context, owner?, depends_on?, phase?, workspace?}` | Yeni todo tapşırıq |
| `claim_task {id?}` | Tapşırığı götürür. Id verilməsə, götürə biləcəyin ən kiçik ID-li tapşırığı öz workspace-indən götürür. |
| `finish_task {id, result, met}` | Nəticəni yazır, yerinə yetirilən meyarları işarələyir, tapşırığı review-a keçirir |
| `review_task {id, verdict, note}` | `approve` tapşırığı done edir, `reject` todo-ya qaytarır. Öz işini review etmək olmur. |

**Lövhə alətləri** yalnız server lövhə ilə işləyəndə verilir:

| Alət | Nə edir |
|---|---|
| `board_status` | Sənin kartın, workspace-dəki kartlar (ad, agent, vəziyyət), kim kimə bağlıdır, hansı agentləri açmaq olar |
| `spawn_agent {agent, name, prompt?, yolo?}` | Yanında yeni agent kartı açır: sənə bağlı, `name` ilə (rola görə) adlanmış. `prompt` hazır olanda terminala yazılır. |
| `stop_agent {name}` | Agentin prosesini bitirir və kartı götürür. Öz kartını dayandırmaq olmur. |
| `send_message {to, text}` | Sənə naqillə bağlı agentin terminalına mesaj yazır və Enter basır |
| `open_web {url, name?}` | Kartının yanında veb plitə açır (məs. `http://localhost:5173`) |
| `ask_human {question, options}` | Zəngdə sual göstərir (variantlarla və ya boş siyahı ilə sərbəst cavab). Cavab terminala `[insan]: …` kimi gəlir. |
| `read_terminal {name, lines?}` | Agentin ekranını mətn kimi oxuyur |

---

## 13. Təhlükəsizlik
- **Şəbəkə:** server yalnız `127.0.0.1`-də dinləyir. Başqa kompüterdən daxil olmaq mümkün deyil.
- **Same-origin:** `/api/*` və `/ws/term` yalnız lövhənin öz səhifəsindən qəbul olunur. Bu, açıq başqa saytın terminallarına yazmasının qarşısını alır.
- **MCP:** hər sorğu `Authorization: Bearer <token>` tələb edir. Token agentin adını və rollarını müəyyən edir. `X-Pitwall-Session` yalnız hex və `-` ola bilər, ən çox 64 simvol.
- **Sirlər:** fayl ağacı və «Sənədlər» sirr kimi görünən adları (`.env`, açarlar, tokenlər) göstərmir və açmır. Tokenlər yalnız `agents.yaml`-dadır.
- **Vault-a yazmaq:** yalnız mövcud `.md` qeydinə, versiya yoxlaması ilə və atomik yazılır. Tapşırıq və jurnal qovluqlarına lövhədən yazmaq olmur.
- **YOLO** agentlərə icazəsiz fayl dəyişmək və əmr işlətmək imkanı verir. Onu yalnız etibar etdiyin layihədə aç.

---

## 14. Yoxlama və inkişaf
```sh
cargo test --workspace                                 # 153 test
cargo clippy --workspace --all-targets -- -D warnings
npm --prefix web run build
npm --prefix web run e2e                               # 49 Playwright ssenarisi
```
- e2e üçün Chromium lazımdır: `npx playwright install chromium`.
- Hər ssenari öz portunda (7754–7807), müvəqqəti lövhə və vault ilə işləyir; 7777-yə toxunmur.
- e2e-dən əvvəl `cargo build -p pitwall-cli` və `npm --prefix web run build` lazımdır. e2e gedərkən onları yenidən işlətmə.
- Tək ssenari: `node web/e2e/docs.mjs`. Bir neçəsi: `node web/e2e/run.mjs waiting mission`. Ekran görüntüləri üçün `ORCH_E2E_SHOTS=<qovluq>` dəyişənini ver.
- Zənciri `web/e2e/run.mjs` işlədir. Düşən ssenari bir dəfə təkrarlanır. Təkrarda keçən yekunda «FLAKY» kimi göstərilir və zənciri dayandırmır. İki dəfə düşən zənciri çıxış kodu 1 ilə bitirir. Yekun sətri belədir: `e2e: N passed, N flaky, N failed`. Təkrarı söndürmək üçün `ORCH_E2E_RETRIES=0` ver. FLAKY çıxan ssenari düzəldilməlidir, onu görməzdən gəlmə.
- Dev rejimi: `npm --prefix web run dev` (`http://127.0.0.1:5173`). API üçün `pitwall serve --local` ayrıca işləməlidir.
- README-nin görüntüləri (`docs/media/*.png`) `node web/e2e/showcase.mjs` ilə çəkilir. Skript zəncirə daxil deyil. Agentlərin yerinə iş jurnalı çap edən skriptlər işləyir, real CLI işə düşmür və token xərclənmir. Lövhə müvəqqəti, server isə `pitwall` adlı müvəqqəti qovluqda işləyir.

---

## 15. Problemlərin həlli
| Problem | Səbəb | Həll |
|---|---|---|
| Agent `tasks` alətlərini görmür | Qoşulmayıb və ya server işləmir | `pitwall serve --local`, sonra `pitwall connect <agent> --apply`; agenti yenidən başlat |
| `401` / «send Authorization: Bearer» | Token yoxdur və ya köhnədir | `export PITWALL_TOKEN="$(pitwall token <agent>)"`, `connect`-i təkrarla |
| «board is not open in a browser» | Lövhə alətlərini səhifə yerinə yetirir | `http://127.0.0.1:7777`-ni aç, səhifəni yenilə |
| Lider agent workspace-i tapmır | `X-Pitwall-Session` başlığı yoxdur | `pitwall connect claude --apply`-ı yenidən işlət |
| Yeni funksiyalar (zəng, «Sənədlər») görünmür | Səhifə köhnə build-dədir | Səhifəni yenilə; server dəyişibsə, `pitwall serve`-i yenidən başlat |
| agy hər `tasks/…` alətindən əvvəl «Allow calling this tool?» soruşur | Pitwall alətləri agy-nin icazə siyahısında yoxdur | `pitwall connect agy --apply`, sonra agy kartını yenidən başlat. Açıq menyuya cavab ver (1 və ya 3). |
| İcazə gözləyən kart «HAZIR» deyir | CLI-ın sual mətni tanınmır | Mətni `web/src/status.ts`-dəki `WAITING_PATTERNS`-ə əlavə et; agy-nin «Allow calling this tool?» menyusu artıq tanınır |
| Agent kartı solğundur | CLI `PATH`-da yoxdur | CLI-ı quraşdır və ya «Bütün agentlər»də öz əmrini yaz |
| Terminal açılmır, env çatmır | `pitwall serve` başqa mühitdən işə salınıb | Serveri adi terminaldan işə sal |
| Səs düyməsi işləmir | Brauzerdə Web Speech API yoxdur | Chrome və ya Edge istifadə et, mikrofona icazə ver |
| «Sənədlər»də «dəyişib; saxlanmadı» | Qeyd sən redaktə edərkən dəyişib | «Yenidən yüklə», sonra dəyişikliyini təkrarla |
| Terminal gözlənilən qovluqda açılmır | Başqa layihə açıqdır | Yuxarı paneldəki repo seçiminə bax, lazım olan repo-nu aç |
| «Başqa layihə açılıb: səhifə yenilənir» | Başqa tabda başqa repo açılıb | Səhifə özü yenilənir; lövhə açıq repo-nunkudur |
| İstifadə paneli «Loglar oxunur…» deyir | İlk oxuma: loglar böyükdür | Bir neçə saniyə gözlə; sonra keşdən oxunur |
| İstifadə etiketi görünmür | CLI-ın logu yoxdur və ya son 14 gündə işlənməyib | Paneldə «Log tapılmadı» yazısına bax |
| Disk dolur | `target/debug` böyüyür | `cargo clean` və ya `target/debug/incremental`-ı sil |

---

## 16. Məhdudiyyətlər
- Yalnız lokal rejim var: giriş, çox istifadəçi və uzaq server yoxdur.
- Lövhə alətləri üçün səhifə açıq olmalıdır.
- Hələ yoxdur:
  - Agentin özünün loop yaratması (MCP) və loop-ların server yenidən başlayanda saxlanması;
  - agy-nin token sayı (logu protobuf-dadır), istifadə limitinin özü (yalnız logdan təxmin);
  - qlobal yaddaş;
  - «yalnız bir agent görüm» fokus rejimi.
- Açıq işlər: GitHub Issues. Açıq suallar: `obsidian/Plan/Açıq suallar.md`.
- Lisenziya: `MIT OR Apache-2.0`, istifadəçinin seçimi (D-013). Müəllif: Gadim Gadimov.
