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
| **Workspace** | Lövhənin tabı. Hər workspace-in öz kartları və öz tapşırıqları var. Azərbaycanca interfeysdə də yalnız bu termin işlədilir, «iş sahəsi» yox (T-117, S-75). |
| **Tapşırıq** | `obsidian/Tapşırıqlar/T-XXX.md` faylı. Statusu `todo → in_progress → review → done` ardıcıllığı ilə dəyişir. Lazım olmayan tapşırıq `cancelled` olur. |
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

`pitwall` binarı `target/debug/pitwall`-dadır. Rahatlıq üçün `cargo install --path crates/pitwall-cli` ilə `~/.cargo/bin`-ə qoymaq olar. Lövhə binarın içindədir (§5.24), ona görə quraşdırılmış `pitwall` lövhəni istənilən qovluqdan açır. Lövhəni binara salmaq üçün `npm --prefix web run build` cargo-dan əvvəl işləməlidir.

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
| `--local` | — | Lokal rejim: yalnız `127.0.0.1`-də dinləyir, giriş yoxdur. `--local` və ya `--public-url`-dan biri məcburidir. |
| `--public-url <URL>` | env `PITWALL_PUBLIC_URL` | Server rejimi (komanda serveri): girişlə, üzvlərlə, runner-lərlə. Bax «Komanda serveri» aşağıda. |
| `--data <DIR>` | env `PITWALL_DATA` | Server rejimində bütün vəziyyətin qovluğu: `team.json`, lövhə, `agents.yaml`, vault. |
| `--listen <ADDR>` | env `PITWALL_LISTEN`, `0.0.0.0:7777` | Server rejimində dinlənilən ünvan. |
| `--port <PORT>` | `7777` | Port |
| `--web-dir <DIR>` | `web/dist` | Lövhənin build olunmuş faylları. Qovluq yoxdursa, binarın içindəki lövhə verilir (§5.24). |
| `--tasks <DIR>` | `obsidian/Tapşırıqlar` | Tapşırıq qovluğu. Onun valideyni «Sənədlər» panelinin vault-udur. |
| `--journal <DIR>` | `obsidian/Jurnal` | Hər status keçidi günün jurnal faylına yazılır |
| `--board <FILE>` | `.pitwall/board.canvas` | Lövhənin vəziyyəti (JSON Canvas) |
| `--agents <FILE>` | `~/.config/pitwall/agents.yaml` | Agentlərin tokenləri və rolları |

### Komanda serveri (server rejimi)
Komanda bir serverdə işləyir, hər üzvün terminalları isə öz kompüterində açılır (D-014, D-015, D-016). Ətraflı müqavilə: [`docs/server-rejimi.md`](server-rejimi.md). Coolify-da qurulum: [`docs/coolify.md`](coolify.md).

- **Server.** Bunu işlədir: `PITWALL_ROOT=k4 PITWALL_ROOT_TOKEN=<gizli> pitwall serve --public-url https://board.example.com --data /data`. Lövhə, tapşırıqlar və üzvlər `/data`-dadır. Server terminal açmır.
- **Runner.** Hər üzv öz kompüterində `pitwall-runner`-i işlədir (Linux və Windows). O, `wss://…/ws/runner`-ə üzvün tokeni ilə qoşulur və onun terminallarını yerli olaraq açır. Server yenidən başlayanda terminallar ölmür: runner yenidən qoşulur və ekranı geri göndərir.
- **Rollar.**
  - `root` (env-dən, həmişə Main) hamını görür.
  - `admin`-i root müvəqqəti verir.
  - `member` yalnız öz workspace-ini (`ws-<ad>`) və terminallarını görür.
  - Root workspace-ləri birləşdirəndə üzvlər bir-birinin kartlarını görür, amma başqasının terminalına yazmaq olmur. Root yalnız agent kartlarına yaza bilər, shell-lərə yox.
- **Giriş.**
  - Hər üzvün tokeni var (`pitwall_m_…`). Root onu «Üzvlər» panelində yaradır. Serverdə yalnız tokenin SHA-256-sı saxlanır.
  - Brauzer `HttpOnly; Secure; SameSite=Strict` cookie alır, proqramlar `Authorization: Bearer` göndərir.
- **Bir qovluqda qarışmadan.**
  - Hər agent kartı öz git worktree-sində işləyir: `<repo>/.pitwall/worktrees/<kart>`, branch `pitwall/<üzv>/<kart>`. Üzvün öz checkout-u dəyişmir.
  - Tapşırıqlarda agent `claude@besir` kimi görünür. `claim_task` eyni faylları paralel götürməyə icazə vermir.
- **Qovluq seçici.** «Layihələr»də yol əl ilə yazılmır: qovluqlar üzvün öz kompüterindən, runner vasitəsilə göstərilir.
- **Bir tabda bir neçə repo (D-021, T-190).** Workspace-in əsas layihəsindən başqa «Digər repo-lar» da ola bilər, məsələn sayt və API. Hər birini hər kəs layihə panelində öz qovluğuna klonlayır. Başladıcıda «Repo» seçilir, kart həmin repo-nun qovluğunda, öz worktree-sində açılır. Ətraflı: `docs/server-rejimi.md` §9a.
- **Audit jurnalı (D-021, T-189).** Başqasının terminalına kim, nə vaxt, nə etdi `/data/audit/<gün>.jsonl`-da qalır. Bura yazı, `/input`, agent mesajı, siqnal, bağlamaq, icazə və «Mesaj qəbul etmirəm» dəyişməsi düşür. Klaviatura mətni yazılmır, yalnız bayt sayı. Agent mesajının mətni yazılır. Səhifədən yazı dəqiqədə bir qeydə yığılır. Fayllar 30 gün qalır. Root və adminlər «Üzvlər» panelinin «Audit» bölməsində oxuyur (`GET /api/audit?day=`).

### Digər əmrlər
| Əmr | Nə edir |
|---|---|
| `pitwall connect <claude\|agy\|codex> [--apply]` | Agent CLI-ına `tasks` MCP serverini əlavə edir. `--apply` olmadan yalnız əmri göstərir. |
| `pitwall token <agent>` | Agentin tokenini çap edir: `export PITWALL_TOKEN="$(pitwall token codex)"` |
| `pitwall init [DIR]` | Layihədə tapşırıq alətləri üçün lazım olanları yaradır (S-83). Yaradılanlar: `obsidian/Başla.md`, `Proses/Agent protokolu.md` (ümumi qaydalar), `Şablonlar/Tapşırıq.md`, boş `Tapşırıqlar/` və `Jurnal/` (`.gitkeep` ilə). Olan faylı üstündən yazmır, nəyi yaratdığını və saxladığını deyir, sonra növbəti əmrləri göstərir. Token çap etmir. |
| `pitwall --version` | Versiya |
| `pitwall-runner update [--check]` | Runner-i son release-ə yeniləyir (v0.1.3-dən, T-191). Faylı `SHA256SUMS` ilə yoxlayır və binarı atomik dəyişir. `--check` yalnız yeni versiyanın olub-olmadığını deyir. Ətraflı: `docs/coolify.md` «Yenilə». |

- Quraşdırılmış `pitwall` başqa layihədə `obsidian/Tapşırıqlar` tapmasa, tapşırıq alətləri sönülü qalır. Bu halda serve logu və lövhənin tapşırıqlar paneli `pitwall init`-i göstərir. `init`-dən sonra serveri yenidən başlatmaq lazımdır.
- Şablonlar binarın içindədir: `crates/pitwall-cli/templates/` və repodakı `obsidian/Şablonlar/Tapşırıq.md`. Test şablonlarda bu layihənin qərarlarına (D-0…), «Mərhələ»yə və «Rollar»a keçid olmadığını yoxlayır.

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
- **agy** hər MCP alətindən əvvəl icazə soruşur («Allow calling this tool?»). `pitwall connect agy --apply` bunu Pitwall-un alətləri üçün aradan qaldırır: `~/.gemini/antigravity-cli/settings.json` faylında `permissions.allow` siyahısına `mcp(tasks/<alət>)` qaydaları əlavə edir. Qaydalar tapşırıq alətləri, `board_status`, `send_message`, `read_terminal`, `ask_human`, `reply`, `say` və `open_web` üçündür. Agent açmaq və dayandırmaq (`spawn_agent`, `stop_agent`) yenə soruşulur.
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
| **Aşağıda** | Əmr sətri (Main agentinin seçimi, mikrofon, tarixçə) və hazır düymələr: «Yeni terminal», «Spawn 4», «Qrup», «Orkestrator», «Hamısını dayandır», «Davam et», «Hamısını bitir» |
| **Sol aşağı** | Toast-lar (S-58, T-105): sol panelin sağında, əmr sətrinin və düymələrin üstündə, yan panellərin solunda. Ən yenisi aşağıdadır, eni 400 px-ə qədərdir. Toast düyməni, əmr sətrini və açıq panelin formasını örtmür. Yoxlama: `web/e2e/toasts.mjs` (1440×900 açıq tapşırıq paneli ilə, 1024×700) |

**Qısa pəncərə (T-114, S-68).**
- Sol alət panelində 15 düymə var, tam ölçüdə 602 px-dir. 700 px-dən alçaq pəncərədə panellərin düymələri pillə-pillə kiçilir: 30, 27, 24 px. Hədlər 700, 590 və 520 px-dir. Boşluqlar da kiçilir. Sağ alət paneli də eyni qaydaya tabedir.
- Panel scroll etmir, çünki fiqurlar menyusu onun içindədir və scroll onu kəsərdi.
- Əvvəl panel lövhə sahəsindən (`main.canvas`) uzun idi. Aşağıdakı alətə (pozan) klik bütün sahəni sürüşdürürdü: 1280×640-da 11 px, 1024×560-da 98 px, 900×480-da 178 px. Sonra panellər, qələm paneli və yuxarıdakı alətlər yuxarı panelin altında qalırdı.
- İndi sahə heç vaxt sürüşmür (`overflow: clip`).
- **Hazır düymələr dar pəncərədə (T-115, S-110):** əmr sətrinin üstündəki yeddi düymə bir sətirdə qalır.
  - Əvvəl az dilində 944 px-dən, en dilində 865 px-dən dar pəncərədə iki sətrə bükülürdü.
  - `CommandBar` sıranı ölçür və bir sətirdə qalan ən geniş görünüşü seçir (`data-fit`): `full` (olduğu kimi), `tight` (padding 9 px, boşluq 4 px, 11.5 px yazı), `icons` (yalnız ikon). Ölçü yazıların dilinə görə dəyişdiyi üçün media query yox, ölçmə işlədilir. Sıra `<html>`-in ResizeObserver-i ilə yenidən ölçülür, çünki emulyasiya olunan viewport resize hadisəsi göndərmir.
  - İkon rejimində hər düymənin adı `aria-label`-dadır, izahı title-dadır. Təsdiq halında «Təsdiq et: hamısını bitir» yazısı ikon rejimində də görünür.
  - `.pills`-də keçid yoxdur (`transition-property: none`). T-116-dan əvvəl reduced motion-da `max-width` 1 ms keçidlə dəyişirdi və sıra bir addım gec ölçülürdü.
  - Yoxlama: `bar.mjs` (reduced motion-da). 1600, 1024, 900 və 760 px-də, az və en dillərində sıra bir sətirdir və ekranın içindədir. Seçilən rejimlər: az full, full, tight, icons; en full, full, full, icons. Adlar düzgündür, təsdiq yazısı görünür.
- **Reduced motion (T-116, S-112):** sistem «hərəkəti azalt» deyəndə animasiyalar 1 ms çəkir və bir dəfə oynayır, son vəziyyətə çatır. Keçidlər isə ümumiyyətlə yoxdur (`transition-duration: 0s`).
  - Əvvəl keçidlər də 1 ms idi. `transition-property`-nin default dəyəri `all` olduğu üçün keçidi olmayan elementlərdə də en, `max-width`, padding 1 ms keçidlə dəyişirdi. Ölçən kod (ResizeObserver, `offsetWidth`) köhnə dəyəri oxuyurdu.
  - Kodda `transitionend` dinləyicisi yoxdur, ona görə 0 təhlükəsizdir.
  - Yoxlama: `motion.mjs`. Reduced motion-da elementin eni 100-dən 200 px-ə dəyişəndə `offsetWidth` dərhal 200 verir (əvvəl 100 verirdi). Kart, düymə, panellər, yuxarı panel və əmr sətrinin hesablanmış `transition-duration`-u 0-dır.
- Menyular da ölçüldü (S-68): sağ klik menyuları, spawn siyahısı, Main menyusu, zəng və repo menyusu 1280×640 və 1024×560-da ekranda qalır.
- Yoxlama: `ink.mjs`. 1280×640, 1024×560 və 900×480-da hər iki panel sahəyə sığır: sol panel 502/596, 435/516, 390/436 px. Pozana klikdən sonra `scrollTop` 0-dır və panelin yeri dəyişmir. Qələm paneli yuxarı panelin altındadır və görünür.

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
  - Bir Ctrl+Z bütün səliqəni geri alır, Ctrl+Shift+Z yenidən edir (`oneUndoStep`).
  - Sürükləmədən dərhal sonra (`UNDO_BURST_MS` daxilində) basılsa da ayrıca addımdır: birinci Ctrl+Z səliqəni, ikincisi sürükləməni geri alır.
  - Yoxlama: `team.mjs` (T-126, S-10). Lövhə koordinatları müqayisə olunur, ekrandakı yer yox. `oneUndoStep` çıxarılanda test düşür, çünki bir Ctrl+Z sürükləməni də aparır.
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
- **Bərabər yaxın adlar (T-134, S-59):** bir neçə ad eyni məsafədədirsə, hamısı təklif olunur. Məsələn, shell 1–3 olanda `shel-4` hər üçünə 2 redaktə uzaqdadır. Sətir ««shel-4» adlı kart yoxdur. Bunu nəzərdə tuturdun: @shell-1, @shell-2 və ya @shell-3?» deyir, hər ad öz düyməsidir və yalnız o karta göndərir. «Bəli, göndər» yalnız tək təklifdə çıxır. `closest` indi ən yaxın adların hamısını qaytarır. `@ad`-sız xəta mesajı (`unknownCard`) da hamısını sayır.
- **Klaviatura:** sətir görünərkən əmr sətrində Tab «Düzəlt» edir, kursor sətirdə qalır. Ctrl+Enter (⌘+Enter) tək təklifi göndərir. Bir neçə təklif varsa, Ctrl+Enter heç nə etmir, kart seçilmir. Düymələrin title-ı qısayolu göstərir. Açarları əmr sətri `CommandInput`-un `onKey` propu ilə tutur.
- Yoxlama: `names.mjs`. Ctrl+Enter shell 1-ə göndərir, Tab `@shell-2 …` yazır. Üç kartda `shel-4: …` üç düymə göstərir, Ctrl+Enter heç yerə göndərmir, `@shell-3` kliki yalnız shell 3-ə göndərir. Köhnə kodla addım düşür.
- **Bir neçə təklifdə «Düzəlt» (T-137, S-125):** kart insanın əvəzinə seçilmir. «Düzəlt» və Tab adların ortaq başlanğıcını yazır (`sharedStart`): `shel-4: echo …` üçün `@shell- echo …`. Kursor `@shell-`-dən sonra qalır və ad siyahısı üç adla açılır. Ox və Enter (və ya Tab, klik) birini seçir.
- **Ad avtodoldurması əmrin içində:** siyahı əvvəl yalnız sahədə tək `@ad` olanda açılırdı. İndi kursor birinci sözdə olanda da açılır, ardınca əmr olsa belə. Seçilən ad yalnız birinci sözü əvəz edir, əmrin qalanı qalır.
  - Birinci söz artıq tam bir kartın adıdırsa və ardınca mətn gəlirsə, siyahı açılmır. Yoxsa `shell-1` və `shell-1b` olanda Enter göndərmək əvəzinə adı `shell-1b`-yə dəyişərdi.
  - Kursorun yeri sahənin mətni ilə birlikdə saxlanır. Mətni kənardan dəyişmək (tarixçə, səs, `Düzəlt`) kursoru sona qoyur. Kodla qoyulan kursor (`setSelectionRange`) React-in `onSelect`-ini işə salmır, ona görə brauzerin `selectionchange` hadisəsi də dinlənir.
- Yoxlama: `names.mjs`. Tab `@shell- …` yazır, kursor 7-dədir, siyahıda üç ad var. ↓ Enter `@shell-2 echo …` verir, Enter yalnız shell 2-yə göndərir. shell 3 «shell 1b» adlandırılanda `@shell-1 echo …` (kursor adın içində) siyahı açmır və shell 1-ə gedir. Qaydanı çıxaranda addım «opens the list: @shell-1b» ilə düşür.
- «Bəli, göndər» və «Olduğu kimi göndər» göndərmə bitəndə sahəni yalnız orada hələ göndərilən mətn qalıbsa təmizləyir (S-78, T-104). Göndərmə gedərkən yazılan yeni əmr sahədə qalır və öz sualını açır. Əvvəl sahə şərtsiz boşalırdı və yeni əmrin sualı da bağlanırdı: `names.mjs` bu səbəbdən arabir düşürdü.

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

- Sağ panellər yarımşəffafdır və əmr çubuğuna qədər uzanır. Ona görə sağ panel açıq olanda əmr çubuğunun «Sına: …» ipucu gizlənir, panel bağlananda qayıdır (S-80).
- Tapşırıqlar panelinin «sönülüdür» mətnindəki əmrlər sətirdən bölünmür (S-89).
- **Tapşırıqlar panelinin eni (T-129, S-109):** panel `min(780px, ekran − 360 px)` endə açılır. Sol kənarı (`tasks-resize`, `role="separator"`) dartılır: sola dartanda panel genişlənir, sütunlar da onunla. En 520 px ilə ekran − 360 px arasındadır.
  - En `localStorage['orch.tasksWidth']`-da qalır: panel bağlanıb açılanda və səhifə yenilənəndə də. Dar ekranda CSS `max-width` onu ekrana sığdırır.
  - Klaviatura: tutacaq fokuslanır, ← 32 px genişləndirir, → 32 px daraldır. İki klik defolt enə qaytarır və saxlanmış eni silir. Üstünə gələndə və fokusda kənarda vurğu xətti görünür.
  - Yoxlama: `tasks.mjs`. 300 px dartmaq paneli 780 px-dən 1080 px-ə çıxarır, sütunlar genişlənir. En yenidən açılanda və yeniləmədən sonra qalır. ← → işləyir, panel ekrandan böyük olmur. İki klik defolta qaytarır.
- **Başqa sağ panellər də (T-131, S-122):** Missiya xəritəsi (340), Fayllar (380), Sənədlər (460) və Laylar (320) eyni tutacağı alır. Hər panelin öz açarı var: `orch.missionWidth`, `orch.filesWidth`, `orch.docsWidth`, `orch.layersWidth`.
  - Minimum en panelin adi enidir. Dartılmış en inline `max-width: calc(100% - 360px)` ilə dar ekrana sığır. Dartılmayanda panelin öz CSS-i (kiçik ekran qaydaları ilə) olduğu kimi qalır.
  - Kod: `web/src/components/PanelResize.tsx` (`usePanelWidth(key, min, usual, testId)` → `panelRef`, `style`, `handle`). Tapşırıqlar paneli də onu işlədir. CSS sinfi `.panel-resize`-dir.
  - Yoxlama: `tasks.mjs` dörd paneli bir-bir açır. 200 px dartanda panel 200 px genişlənir, bağlanıb açılanda en qalır, iki klik adi enə qaytarır və açar silinir.

### 5.7 Lövhə alətləri
- **Mətn, qeyd, checklist:** başlıqlar, rəngli yapışqan qeydlər, işarələnən siyahılar.
- **Fiqurlar və ox:** düzbucaqlı, ellips, romb; ox iki node-u birləşdirir.
- **Qələm və pozan:** sərbəst çəkmək və silmək.
  - Qələm panelinin önündə «Qələm | Pozan» cütü var (`aria-pressed`, ipucunda P və E qısayolları). Biri basılanda o biri buraxılır, rejimi sol panelə qayıtmadan dəyişmək olar. Qələmdə cütdən sonra rənglər və qalınlıq gəlir, pozanda yalnız cüt qalır (T-122, S-115).
  - Əvvəl pozanda panel yalnız «Silmək üçün xəttin üstündən keç» yazırdı. Yuxarıdakı ipucu da eyni cümləni deyirdi.
  - Yoxlama: `ink.mjs`. Pozanda cümlə ekranda bir dəfədir. Cütlə qələmə keçəndə rənglər görünür və ipucu «lövhəyə çək» deyir. Klaviatura (fokus + Space) ilə pozana qayıtmaq olur. Esc fokus cütdə olanda da pozanı bağlayır.
- **Şəkil:** faylı lövhəyə sürüklə və ya yapışdır (ən çox 10 MiB). Fayl `.pitwall/files/` qovluğuna yazılır.
- **Veb:** lövhədə səhifə, tablar və ünvan sətri ilə. `localhost` dev serverini canlı göstərmək üçündür.

### 5.8 Ayarlar
| Ayar | Nə edir |
|---|---|
| Yolo rejimi | Yeni agent kartları icazə soruşmadan başlayır ([§5.2](#52-kartlar)) |
| Səs dili | Mikrofonla yazmağın dili: `az-AZ`, `tr-TR`, `en-US`, `ru-RU` |
| Səs tanıma | Mühərrik: «Avtomatik» (brauzer dinləyə bilirsə brauzer, yoxsa Whisper), «Brauzer», «Whisper» ([§5.26](#526-whisper-ilə-səslə-yazmaq-t-106)). Altında indiki mühərrik və ya nəyin çatmadığı yazılır. |
| Tema | Yuxarı paneldəki düymə: açıq və ya tünd |
| Maskot | Yuxarı paneldəki pişik düyməsi (`orch.mascot`): açıq olanda əmr sətrində Kitty görünür, söndürüləndə klassik orb qayıdır |

Bu seçimlər brauzerin `localStorage`-ında `orch.*` açarları ilə saxlanılır.

- **Açıq tema və sabit rənglər (T-120, S-41):** sol paneldə «Mətn», «Ox», «Qələm» və «Pozan»ın öz rəngi yoxdur, neytral `--tool-tint` ilə çəkilirlər. Bu dəyişən tünd temada `#d9d6d0`, açıqda `#66635c`-dir. Əvvəl sabit `#d9d6d0` idi və ağ paneldə 1.5:1 kontrast verirdi, sanki düymələr söndürülmüşdü. İndi açıqda 6:1, tündə 12.8:1-dir. Paneldəki rəng (`tint`) yalnız CSS-ə (`--tint`) gedir, ona görə dəyişən ola bilər. Yoxlama: `theme.mjs` hər iki temada üç ikonun relsin fonu ilə kontrastını ölçür və 3:1-dən az olanda düşür (WCAG 1.4.11).
- **Agent nişanları açıq temada (T-132, S-116):** `.agent-badge` ikonu agentin rəngindədir. Açıq temada bu rənglər öz 15%-lik fonunda solğun idi: Goose 1.3:1, Cursor 1.4:1, OpenCode 1.7:1, doqquzdan səkkizi 3:1-dən aşağı.
  - İndi açıq temada ikon `color-mix(in srgb, var(--tint) 60%, black)` ilə çəkilir. Fon və haşiyə tintdə qalır, tünd tema dəyişmir. Öz rəngini çəkən loqolara (Claude, Codex, Antigravity, Gemini) təsir yoxdur.
  - Nəticə: ən aşağısı Goose 3.6:1, Cursor 3.8:1, qalanları 4.4–9:1. Tünd temada ən aşağısı 5.4:1.
  - Yoxlama: `catalog.mjs`. «Agent yarat» siyahısındakı `currentColor` ilə çəkilən hər nişan (agentlər, Orkestrator, qeyd, fiqurlar) iki temada ölçülür və ≥3:1 olmalıdır. Köhnə CSS ilə 14 nişan düşür.
  - Ölçmədə Chrome `color-mix` rəngini `color(srgb r g b)` kimi, 0–1 dəyərlərlə qaytarır. Bunu `rgb()` kimi oxumaq rəngi qara edir və hər şey 14.8:1 görünür.

- **Tema keçidi (T-121, S-42):** `setTheme` temanı `document.startViewTransition` daxilində dəyişir. Brauzer səhifənin köhnə və yeni şəklini bir dəfə çəkir və onları 260 ms ərzində çarpaz keçirir (`::view-transition-old/new(root)`).
  - Əvvəl `:root.theme-fade *` hər elementə 260 ms rəng keçidi verirdi. Bir keçiddə 681 element ayrı-ayrılıqda rəng dəyişirdi və hər kadr bütün səhifənin stilini yenidən hesablayırdı. 4 terminalla uzun tapşırıqlar cəmi 394–475 ms idi (ən uzunu 216 ms) və keçid qırıq-qırıq gedirdi. İndi 0–60 ms-dir.
  - Keçid gedərkən `theme-switch` sinfi bütün element keçidlərini söndürür. Söndürməsə, öz rəng keçidi olan element yeni şəkildə yarı yolda qalar və fade bitəndə sıçrayardı.
  - Terminalın xterm teması `useLayoutEffect`-də verilir, ona görə yeni şəkildə terminal artıq yeni rəngdədir.
  - «Hərəkəti azalt» rejimində və `startViewTransition` olmayan brauzerdə tema eyni klikdə dəyişir.
  - Məlum kiçik təsir: keçid zamanı (~0.4 s) Chromium heç nəyi hover etmir. Ona görə siçanın altındakı toggle keçid bitəndə hover rəngini geri alır. Bu müddətdə klik də səhifənin köküna düşür. `::view-transition { pointer-events: none }` bunu dəyişmir.
  - Yoxlama: `theme.mjs` keçidi səhifənin içində kadr-kadr izləyir. İlk 600 ms-də rəng keçidi olmamalıdır, view-transition animasiyası olmalı və 1 s-də bitməlidir. `ready` anında terminalın fonu və mətni yeni temada olmalıdır. Reduced motion-da tema klikdə dəyişməli və çarpaz keçid olmamalıdır.

### 5.9 Workspace-lər
- Hər tab ayrı workspace-dir: öz kartları və öz tapşırıqları var.
- Hər workspace-in öz kamerası var. «+» ilə açılan yeni workspace 100%-də başlayır (T-118, S-113). Əvvəl kamerası olmurdu: boş workspace-ə «Hamısını göstər» heç nə etmirdi və əvvəlki workspace-in zoom-u (məsələn 48%) qalırdı, ilk kart xırda görünürdü. Köhnə workspace-ə qayıdanda onun öz zoom-u qalır. Yoxlama: `board.mjs`.
- **Boş workspace (T-127, S-49):** ortada «Bu workspace boşdur» kartı və agent düymələri görünür.
  - Kart lövhəni örtmür: onun üstündə təkər lövhəni sürüşdürür, Ctrl+təkər zoom edir, sürükləmə lövhəni çəkir, sağ klik lövhənin dairəvi menyusunu açır. Klikləri yalnız düymələr tutur (`.empty` üçün `pointer-events: none`, düymələr üçün `auto`).
  - Əvvəl kart ayrıca qat idi: üstündə təkər və sürükləmə işləmirdi, sağ klik isə yalnız T-074-ün sarğısı ilə gedirdi.
  - Yoxlama: `board.mjs`. Kartın başlığı üstündə təkər və Ctrl+təkər, kənarından 90×60 px sürükləmə. Köhnə kodla addım düşür.
- **Ad sahələrinin sərhədi (T-124, S-108):** tab, kart, orkestrator, qrup və lay adları ən çox 40 hərfdir, qrupun rolu 24. Brauzerin `maxLength`-i artıq hərfləri səssiz atırdı: 52 hərflik ad ilk 40 hərfi kimi qalırdı və heç nə demirdi.
  - İndi `web/src/limit.ts`-dəki `capped(max)` bu sahələrə qoşulur. Sahə dolanda `data-full` alır, kənarı və halqası `--warn` rənginə keçir, title «Ən çox 40 hərf» deyir.
  - Sərhəddən artıq yazılan hərf və ya yapışdırma sahəni bir dəfə titrədir (`data-bump`, 280 ms). «Hərəkəti azalt» rejimində animasiya 1 ms-dir, yalnız rəng qalır. Bir hərf silinəndə sahə yenə adi görünür.
  - Yoxlama: `header.mjs` kartın və tabın adına 52 hərflik ad yazır. 30 hərfdə sahə dolu sayılmır, 40-da dolu sayılır və titrəyir. Bir hərf silinəndə işarə gedir.
- Tabdakı nişan onun terminal sayını göstərir. Terminal yoxdursa, nişan görünmür (S-88): əvvəl açıq tabda narıncı «0» görünürdü.
- Agent tapşırıq yaradanda tapşırıq agentin kartının workspace-inə bağlanır (`workspace:` sahəsi). `list_tasks` və `claim_task` default olaraq yalnız həmin workspace-in tapşırıqlarını görür. `list_tasks {workspace: "all"}` hamısını göstərir.
- Tapşırıqlar panelində «Hamısı» seçiləndə başqa workspace-in tapşırığında həmin workspace-in adı çip kimi görünür (T-113, S-12).
  - Əvvəl çip id və rolun yanında 110 px-ə sıxılırdı və 172 px-lik kartda da «Workspa…» yazılırdı.
  - İndi kartın yuxarı sətri bükülür. Yer çatmayanda çip öz sətrinə keçir və adı tam göstərir. Yalnız kartdan uzun ad `…` ilə qısalır, tam adı title-dadır.
  - Yoxlama: `scope.mjs`. «Workspace 1» 172 px-lik və 112 px-lik (900 px pəncərə) kartda kəsilmir. 31 hərflik ad kartın içində qısalır, title-da tamdır.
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
- **Mətn və keçid (T-135, S-39):** sistem buferində başqa yerdən kopyalanmış mətn varsa, Ctrl + V onu ekranın ortasına qoyur. Lövhənin `orch:nodes` işarəsi bu sayılmır.
  - Tək sətirlik `http(s)://…` ünvanı həmin ünvanla veb kart kimi açılır, kartın adı host olur.
  - Başqa mətn qeyd olur. Qısa mətn (240 hərfə və 6 sətrə qədər) yapışqan qeyd, uzunu sərbəst mətn qutusu olur. Mətn qeydin içində olur, redaktə rejimi açılmır, qeyd mətnə görə uzanır. Kənardakı boşluqlar atılır, `\r\n` `\n` olur.
  - Bufer node kopyalanandan sonra dəyişibsə, mətn daha təzədir və yaddaşdakı node-ları üstələyir. İşarə hələ buferdədirsə, node-lar əvvəlki kimi yapışdırılır.
  - Yapışdırma öz geri alma addımıdır, hətta node yapışdırıldıqdan dərhal sonra da: bir Ctrl + Z yalnız onu silir. Əvvəl 1,5 saniyəlik qruplaşdırma pəncərəsi var idi (`oneUndoStep`), ona görə qeyd əvvəlki əmrə qoşulurdu.
  - Yoxlama: `clipboard.mjs`. Mətn ortada qeyd olur, redaktə açılmır, kopyalanmış node-lar yapışdırılmır, Ctrl + Z yalnız qeydi silir. Keçid veb kart olur. `orch:nodes` node-ları yapışdırır.
- **Geri alma qrupları (T-136, S-126):** bir neçə dəyişiklik edən əmr `oneUndoStep()` ilə bir addım olur. Belə əmrlər: yapışdırma, Delete, workspace-i təmizləmək, workspace birləşdirmək, «Səliqəyə sal».
  - Pəncərə 1,5 saniyədir. İnsanın növbəti basması onu dərhal bağlayır: `pointerdown` və ya `keydown`, capture fazasında. Ondan sonrakı əməl öz addımıdır. Məsələn, node yapışdırıb 0,8 saniyə sonra qeyd əlavə etmək iki addımdır. Əvvəl qeyd yapışdırmanın addımına qoşulurdu, bir Ctrl + Z ikisini də silirdi.
  - Əmri başladan basma onun qrupunu bağlamır. Capture dinləyicisi handler-dən əvvəl işləyir: əvvəlki qrupu bağlayır, əmr isə öz qrupunu ondan sonra açır.
  - Oxlar, tək modifikator düymələri (Shift, Ctrl, Alt, Meta) və təkrarlanan basma qrupu bağlamır. Ardıcıl ox basmaları bir addım qalır, qısayolun ilk yarısı əmri kəsmir.
  - Sürükləmə və ölçü dəyişmə əvvəlki kimi `UNDO_BURST_MS` (600 ms) qaydası ilə əvvəlki addıma qoşula bilər.
  - Yoxlama: `clipboard.mjs`. `orch:nodes` ilə yapışdırmadan dərhal sonra (gecikmə ölçülür, 1,3 saniyədən çox olsa test bunu deyir) rail-dən qeyd əlavə olunur. Birinci Ctrl + Z yalnız qeydi, ikincisi yapışdırmanı geri alır. Köhnə kodla birinci Ctrl + Z qrupu da aparırdı.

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
  - Gözləmə kartın özündə də görünür (T-128, S-120): `card-held` zolağı «Əmr gözləyir: … · kart hazır olanda gedəcək» deyir (`data-why="start"`). Əmr gedəndə zolaq gedir.
  - Zolağın «Ləğv et» düyməsi əmri o karta getməkdən saxlayır: toast «… əmr ləğv olundu» deyir. Komandanın başqa kartları əmri yenə alır. Hamısı ləğv olunubsa, əmr sahədə qalır.
  - `held.ts`-də hər gözləyən əmrin səbəbi var: `question` və ya `start`. `start` əmrini `send` özü göndərir. Buraxma döngüsü ona toxunmur, yoxsa hələ siyahıda olmayan kartın əmrini «bağlandı» deyə atardı.
  - Yoxlama: `status.mjs`. Yeni kartda zolaq və mətni yoxlanılır, əmr çatandan sonra zolaq gedir. İkinci yeni kartda «Ləğv et» basılır: o kart əmri almır, birincisi alır. Köhnə gözləmə ilə addım düşür.
- Kod: `web/src/held.ts`, `App.tsx` (`send`, `isStarting`, buraxma döngüsü), `TerminalCard.tsx` (`card-held`).
- **Əmr sahəsində növbə (T-125, S-118):** əvvəlki əmr hələ göndərilərkən Enter basılsa (məsələn, birinci əmr başlayan kartı 10 s-yə qədər gözləyir), ikinci əmr növbəyə düşür.
  - Növbədə olan əmr sahədə qalır. Göndər düyməsi `is-queued` alır, yavaşca nəfəs alır və title «Növbədə: əvvəlki əmr gedən kimi göndəriləcək» deyir.
  - Əvvəlki əmr gedəndə növbədəki göndərilir, əgər sahə hələ eyni mətni saxlayırsa. İnsan mətni dəyişibsə növbə ləğv olunur, çünki hələ yazır.
  - Əvvəl belə Enter səssiz atılırdı: mətn sahədə qalırdı və heç nə demirdi. `status.mjs` buna görə arabir düşürdü (`printf` əmri heç vaxt getmirdi).
  - Göndər düyməsi indi yalnız sahə boş olanda sönükdür. Göndərmə gedərkən `aria-busy` alır.
  - Kod: `CommandInput.tsx` (`submit`, `sending`, `queuedRef`). Əmr sətri və orkestrator eyni komponenti işlədir.
  - Yoxlama: `status.mjs`. Yeni karta iki əmr dalbadal göndərilir: ikincisi növbəyə düşür (düymədə görünür) və ikisi də shell-ə sırası ilə çatır. Köhnə kodla ikincisi 3/3 itirdi. Dövr addımı indi dövrün öz çıxışını (`axin 1…40`) gözləyir. `status.mjs` dalbadal 9 dəfə keçdi.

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
- **Dar kartın başlığı (T-112, S-106):** başlığın öz eni (kartın eni bölü `--card-scale`) 480 px-dən azdırsa, kart `data-head="tight"` alır.
  - Səbəb: 360 px-də MAIN, ALƏTSİZ, YOLO, faza və 4 düymə başlıqdan 61 px enli idi. Flex kartın adını 0 px-ə sıxırdı, düymələr başlıqdan çıxırdı.
  - Dar başlıqda sözlər gedir, nişanlar qalır. Agentin adı gizlənir, çünki solundakı loqo agenti göstərir. «ALƏTSİZ» ikonaya çevrilir, `aria-label` və title qalır. Boşluqlar 8 px-dən 5 px-ə enir.
  - Başlıqda başqa nişan da varsa, fazanın sözü gizlənir və faza yalnız nöqtə olur. Fazanın adı həmişə onun title-ındadır. Nişansız dar kartda faza sözü yerində qalır.
  - Kartın adı heç vaxt 44 px-dən dar olmur, uzun ad `…` ilə qısalır. Geniş başlıqda yer çatmayanda əvvəlcə agentin adı qısalır.
  - Yoxlama: `main.mjs`. Codex Main (MAIN, ALƏTSİZ, YOLO) 360 px-ə daraldılır. Başlıq daşmır, hündürlüyü dəyişmir, bütün hissələr başlığın içindədir. Ad ≥ 40 px-dir, faza nöqtədir və title-ı var, ALƏTSİZ ikonadır. 560 px-də isə faza sözü və «ALƏTSİZ» yazısı yerindədir.
- Kod: `web/src/logos.tsx`, `web/src/agents.ts`, `TerminalCard.tsx` (`typeFor`).

### 5.19 Missiya xəritəsinin inspektoru
- Beş filtr (Hamısı, İşləyir, Gözləyir, Hazır, Dayanıb) 340 px-lik paneldə bir sətirdədir, iki dildə də (T-110, S-64). Əvvəl «Dayanıb» ikinci sətrə düşürdü. Tapşırıqlar panelinin workspace filtri eyni sinfi işlədir, amma uzun adlara görə bükülə bilir (`.tasks-scope`). Yoxlama: `mission.mjs`.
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
  - **«Yenilə»** serverdəki lövhəni götürür. Bu səhifənin açıq workspace-i və hər workspace-in kamerası qalır.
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
  - Qutu seçimindən (Shift + sürükləmə) sonra kartları seçim çərçivəsindən də sürükləmək olar. Bu halda xyflow `onNodeDragStart`-ı birinci seçilmiş kartla çağırır, ona görə ayrıca `onSelectionDragStart` lazım deyil (T-087). Onu əlavə etmək başlanğıcı ikinci dəfə yazardı və yerdəyişmə ikiqat olardı.
- Kart göstəricinin öz hərəkəti ilə yerini dəyişir. xyflow-un dəyişikliyi gəlməsə də kart bir tor addımı belə geri qalmır. xyflow-un öz mövqe dəyişiklikləri basılan nöqtəyə görə düzəldilir.
- Kod: `App.tsx` (`placeDragged`, `followPointer`, `onNodeDragStart`, `onNodesChange`). Yoxlama: `web/e2e/follow.mjs`. Düzəliş söndürüləndə sürətli hərəkətdə kart 200,160-da, çərçivə ilə sürükləmədə isə 320,512-də qalır və test düşür.

### 5.24 Lövhə binarın içində (S-82)
- `crates/pitwall-server/build.rs` `web/dist`-i (içində `index.html` varsa) `include_bytes!` ilə binara yerləşdirir. Yeni crate asılılığı yoxdur. Siyahı yol üzrə sıralanır, server faylı binar axtarışla tapır.
- Server lövhəni belə seçir:
  1. `--web-dir` qovluğu (default: cari qovluqdakı `web/dist`) varsa, diskdən verilir (`ServeDir`). Ona görə inkişaf axını dəyişmir: `npm run build`-dən sonra pitwall-u yenidən build etmək lazım deyil.
  2. Qovluq yoxdursa və binarda lövhə varsa, lövhə binardan verilir. Log: «serving the board built into this binary».
  3. İkisi də yoxdursa, yalnız terminallar qalır. Log xəbərdarlıq edir: əvvəl lövhəni, sonra pitwall-u build et.
- Binardan verilən fayllar:
  - `Content-Type` uzantıya görə təyin olunur.
  - `index.html` `no-cache` ilə verilir. `assets/*` adı məzmununa görədir, ona görə `public, max-age=31536000, immutable`.
  - Olmayan fayl və GET/HEAD-dən başqa sorğu 404 alır.
- Cargo lövhə qovluğunu bütövlükdə izləyir: yeni `npm run build`-dən sonrakı cargo build lövhəni binara yenidən salır, ~20 san. Qovluq yoxdursa, onun valideyni (`web/`) izlənir. Belə olmasa cargo hər build-də skripti işlədib serveri yenidən kompilyasiya edərdi.
- `PITWALL_WEB_DIST=<qovluq>` lövhəni başqa qovluqdan götürür. Olmayan qovluq verilsə, binar lövhəsiz qurulur (CI belə qurur).
- Yoxlama:
  - `crates/pitwall-server/tests/web.rs`: binardakı lövhə, diskdəki qovluğun üstünlüyü, lövhəsiz server.
  - `web/e2e/embedded.mjs`: `web/dist` olmayan qovluqda `--web-dir`-siz server. Səhifə, skript, stil və şriftlər binardan gəlir, qeyd əlavə olunur və saxlanılır. Harness-də `webDir: null` `--web-dir` ötürmür.

### 5.25 İnterfeys dili (S-81)
- Ayarlar → «İnterfeys dili»: Azərbaycanca və ya English. Seçim `localStorage`-da (`pitwall.lang`) saxlanılır, seçəndə səhifə yenidən yüklənir. `<html lang>` dilə uyğun olur.
- Mətnlər kodun yanında, iki dildə yazılır: `L('Bağla', 'Close')` (`web/src/i18n.ts`). Dil səhifə yüklənəndə bir dəfə seçilir.
- Tərcümə hissə-hissə gedir.
  - T-093: yuxarı panel, əmr çubuğu (düymələr, sahə, «Try:» ipucu, «Did you mean»), sağ alətlər paneli, zoom, qısayollar, boş workspace, toast-ların bağlama düyməsi, ayarlar.
  - T-095: sol panel və agent siyahısı (kataloq agentlərinin təsviri daxil), əmr sətrinin düymələri və tarixçəsi, thread, istifadə etiketləri və paneli (ay adları, rəqəm formatı), zəng (suallar), composer (Spawn 4 / Qrup), layihələr ekranı, səs tanımanın xəta mesajları.
  - T-096: kartlar (terminal, orkestrator, qrup çərçivəsi, qeyd, checklist, mətn, fiqur, kod, veb, şəkil), kartın və lövhənin menyusu, xəttin silmə düyməsi, çıxış pəncərəsi, qələm alətləri.
  - T-097: sağ panellər (tapşırıqlar və review forması, missiya xəritəsi və inspektor, dövr, sənədlər, fayllar, qatlar), kartın statusları (`boardApi.ts`-in `PHASE_LABEL`-i, böyük hərfə interfeysin dilində çevrilir), tapşırığı agentə verən əmr: `T-013-ü götür` → `take T-013`.
  - Bu hissədə Azərbaycanca iki düzəliş də edildi. Tapşırıq detalındakı geri düyməsi lövhəyə yox, siyahıya qaytarır, ona görə adı «Siyahıya qayıt» oldu. Sənədlər panelinin vault-suz mesajında köhnə `orch serve` əvəzinə `pitwall serve --local` yazılır.
  - T-098: App.tsx-in toast-ları, yerləşdirmə ipucu, yükləmə və xəta ekranı, «başqa tabda dəyişib» bannerı. Yeni node-ların default adları («Group 1», «Orchestrator», «Note», «Text», «Image», «Pen», «… 's team»). Thread-ə yazılanlar («You», «shell 1 finished», «group: …»), əmr parserinin xətaları, serverə qoşulma xətası, saxlanan çıxışın başlığı.
  - Agentlərə gedən mesajlar da interfeysin dilindədir: handoff, «səni gözləyir» xəbəri, Main-in təlimatı (`team.ts`). Komandaların özü (`spawn`, `kim bitirdi` / `who finished`, `hamı` / `all`, `vəziyyət` / `status`) hər iki dildə işləyir.
  - Köhnə `orch serve` / `orch connect` adları da düzəldi (S-71-in bir hissəsi): toast-larda, yükləmə xətasında və Main-in təlimatında `pitwall serve` / `pitwall connect` yazılır.
  - Əvvəl yaradılmış node-ların adları və thread-də saxlanmış yazılar yazıldıqları dildə qalır.
  - T-101 (S-95): server tapşırıq faylına bölmələri Azərbaycanca yazır. İngiliscə interfeysdə detal paneli bilinən başlıqları ingiliscə göstərir: «Tapşırıq» → Task, «Meyar» → Criteria, «Kontekst» → Context, «Nəticə» → Result, «Qeyd» → Note. Fayl dəyişmir, bilinməyən başlıq (məs. «Plan») olduğu kimi qalır.
- Dil seçilməyibsə brauzer qərar verir (T-099): `navigator.languages`-də `az…` varsa Azərbaycanca, yoxdursa English. Ayarlardakı seçim brauzerin dilindən üstündür. e2e harness brauzeri `az-AZ` dilində açır, ona görə Azərbaycanca mətnləri yoxlayan ssenarilər dəyişmədi.
- README-dəki şəkillər (`docs/media/board.png`, `tasks.png`, `mission.png`) `web/e2e/showcase.mjs` ilə `en-US` brauzerdə çəkilir, ona görə ingiliscədir. Veb kartdakı demo oyun (`demo/ilan`) da dil seçir (T-102, S-98): `?lang=az|en`, sonra brauzerin dilləri, sonra English («Snake»). Sözləri `demo/ilan/i18n.js`-dədir. HTML-dəki sabit mətnlər `data-t` (mətn) və `data-t-label` (`aria-label`) açarları ilə doldurulur, `<html lang>` və `<title>` da dəyişir. `node --test` (demo/ilan) dil seçimini və iki dildə eyni açarları yoxlayır. `showcase.mjs` şəkli çəkməzdən əvvəl oyunun «Snake» olduğunu və Azərbaycan hərfi olmadığını yoxlayır.
- Demo oyun qısa pəncərədə, məsələn veb plitədə (T-110, S-84):
  - 560 px-dən alçaq pəncərədə toxunma düymələri və alt ipucu sətri gizlənir, oyun sahəsi kvadrat qalır və hündürlüyü tutur (`calc(100dvh - 84px)`). Əvvəl 480×320-də sahə ~75 px enə sıxılırdı, başlanğıc kartının ipucu kəsilirdi.
  - Sahə 260 px-dən kiçikdirsə (container query), başlanğıc kartında düymə işarələri gizlənir, başlıq və ipucu qalır. 170 px-dən kiçikdirsə yazılar da kiçilir.
  - Yoxlama `web.mjs`-dədir: test saytı `demo/ilan`-ı HTTP ilə verir. 480×320 və 320×240-da sahə kvadratdır, hündürlüyün ≥55%-ni tutur, kart sahənin içindədir və ipucu kəsilmir. 520×900-da toxunma düymələri yerindədir.
- Komanda dili dəyişmir. `spawn`, `pause all`, `who finished` və Azərbaycanca formalar hər iki interfeysdə işləyir.
- Səs dili (S-92) seçilməyibsə interfeysin dilinə uyğun gəlir: Azərbaycancada `az-AZ`, ingiliscədə `en-US`. Seçilibsə seçim qalır.
- Yoxlama: `web/e2e/lang.mjs`. İngiliscədə səhifənin xam mətn düyünlərində, `title`, `aria-label` və `placeholder`-lərdə Azərbaycan hərfi və xüsusi hərfsiz Azərbaycan sözləri (`qrup`, `kart`, `qeyd`, `orkestrator`, `yeni`, `bitdi`, `yox`) qalmır. Xam mətn ona görə yoxlanılır ki, CSS ilə böyük yazılan «HAZIR» `innerText`-də `ı`-nı itirir. Yoxlanılan yerlər: boş lövhə, ayarlar, agent siyahısı, composer, thread, suallar, istifadə paneli, layihələr, qrupda iki shell, qeyd, checklist, mətn, fiqur, bağlanan orkestrator, kartın və lövhənin menyusu, tapşırıqlar (review-dakı tapşırıq və geri qaytarma forması), missiya xəritəsi və inspektor, qatlar, fayl ön baxışı ilə fayllar, sənədlər, dövr forması. Dil siyahıları və vault/fayl məzmunu (tapşırığın mətni, qeydlər, fayl ön baxışı, ağaclar) interfeys deyil, ona görə yoxlanmır. `later` siyahısı yoxdur. Test yerləşdirmə ipucunu, «Select cards first…» toast-ını, naməlum @ad xətasını, thread-in «You» və «shell 1 finished» yazılarını, yeni node-ların ingiliscə adlarını da yoxlayır. Neqativ yoxlama: bir etiketin tərcüməsi götürüləndə test `projects text: açıq` ilə düşür. Səs dili: seçilməyibsə `en-US`; seçilmiş `ru-RU` reload-dan və dil dəyişəndən sonra qalır. Brauzerin dili: seçim yoxdursa `en-US` kontekstdə «New terminal» və `<html lang="en">`; orada Azərbaycanca seçiləndən sonra «Yeni terminal». Tapşırıq detalı: ingiliscədə Task, Plan, Criteria, Context, Result; Azərbaycancada Tapşırıq, Plan, Meyar, Kontekst, Nəticə.

### 5.26 Whisper ilə səslə yazmaq (T-106)
Firefox və LibreWolf-da Web Speech yoxdur. Orada mikrofon səsi yazır, `pitwall serve` isə onu [whisper.cpp](https://github.com/ggml-org/whisper.cpp) ilə bu maşında mətnə çevirir.
- **Quraşdırmaq:** `scripts/install-whisper.sh [model]`. Skript whisper.cpp-ni müvəqqəti qovluğa klonlayır, `whisper-cli`-ı statik build edir və modeli Hugging Face-dən yükləyir. Default model `small`-dır (~470 MB). Qovluq `${PITWALL_WHISPER_DIR:-~/.local/share/pitwall/whisper}`-dir. Lazımdır: `git`, `cmake`, C++ kompilyatoru, `curl`, `ffmpeg`.
- **Server (`crates/pitwall-server/src/speech.rs`):**
  - Alətləri hər sorğuda axtarır, ona görə model qoyulandan sonra serveri yenidən başlatmaq lazım deyil. Env birincidir: `PITWALL_WHISPER_CLI`, `PITWALL_WHISPER_MODEL`, `PITWALL_FFMPEG`. Sonra qovluqdakı `whisper-cli` və ilk tapılan model: small, medium, large-v3-turbo, large-v3, base, tiny. `ffmpeg` `PATH`-dan götürülür.
  - Env-də verilən yol səhvdirsə, server onu keçib başqasını axtarmır, səhvi adı ilə deyir.
  - `GET /api/speech` → `{engine: "whisper.cpp", model}` və ya `{engine: null, missing}`. `missing` nəyin çatmadığını deyir (məs. `no model (ggml-small.bin …) in …: run scripts/install-whisper.sh`).
  - `POST /api/speech?lang=az-AZ`: gövdə brauzerin yazdığı səsdir (WebM/Ogg Opus, ≤8 MiB). `ffmpeg` onu 16 kHz mono WAV-a çevirir. Sonra `whisper-cli -m <model> -l az -nt -np -f <wav>` işləyir.
  - Cavab `{text}`-dir: `[BLANK_AUDIO]` kimi işarələr və boş sətirlər çıxarılır. Pis dil və ya boş gövdə `400`, böyük gövdə `413`, alət yoxdursa `503`, alət düşəndə `500` alır, sonuncu stderr-in son sətirləri ilə.
  - Eyni anda bir oxuma gedir. Hər addımın 180 s limiti var, vaxt keçəndə proses öldürülür. Müvəqqəti qovluq hər halda silinir.
  - `-ac` (qısaldılmış audio konteksti) işlədilmir. Qısa kliplərdə o daha sürətlidir, amma Azərbaycanca sözləri təkrarlayır və səhv eşidir: «Nijəsən Nijəsən» (tam pəncərə ilə «Necəsən.»).
- **Səhifə (`web/src/speech.ts`):**
  - «Avtomatik» brauzerin tanıması varsa onu, yoxdursa Whisper-i seçir. Mühərrik yoxdursa mikrofon sönülüdür və `title`-da səbəbi yazılır: Chrome/Edge və Whisper-in nəyinin çatmadığı.
  - Whisper ilə səs `MediaRecorder` ilə yazılır. Yazı danışıqdan sonra 1.5 s sükutda (AnalyserNode-un RMS-i), ikinci klikdə və ya 60 s-də dayanır. 8 s heç nə eşidilməsə «Səs eşidilmədi» yazılır və serverə heç nə getmir.
  - Oxunarkən «Mətnə çevrilir…» görünür, mikrofon gözləyir. Mətn sahədəkinin arxasına qoşulur, özü göndərilmir. Xətada qeyd serverin səbəbini göstərir.
  - Seçim `localStorage`-dadır (`pitwall.speechEngine`).
- **Bu maşında real yoxlama:** small modeli, Wikimedia Commons-un Lingua Libre qeydləri (CC BY-SA 4.0), Opus-a çevrilib `POST /api/speech?lang=az-AZ` ilə göndərilib.
  - «sabahınız xeyir» → «Sabahınız xeyr.»
  - «necəsən» → «Necəsən.»
  - birləşdirilmiş klip → «Sabahınız xeyr. Necəsən? Azərbaycan …» («Respublikası» səhv çıxdı)
  - Bir klip yüklü 4 nüvəli maşında ~10 s çəkir. Daha dəqiq Azərbaycanca üçün `medium` (~1.5 GB) və ya `large-v3-turbo`, daha sürətli üçün `base` olar.
- **Yoxlama:**
  - `web/e2e/whisper.mjs`: brauzerin tanıması silinir, mikrofon osilator tonudur, `ffmpeg` realdır, `whisper-cli` saxta skriptdir.
  - Ardıcıllıq: model yoxdursa mikrofon sönülüdür. Model qoyulanda ayarlar «İndi: Whisper (lokal, small modeli)» deyir. Ton və sükut yazını özü dayandırır, «salam dünya» «@Backend»-in arxasına düşür, `-l az` gedir, `-ac` getmir. İkinci klik dayandırır. İngiliscə seçiləndə `-l en` gedir. Whisper düşəndə səbəb göstərilir. Sükut serverə getmir.
  - Rust testləri: dil kodu, alətlərin axtarışı və çatmayanın adı, işarələrin silinməsi, düşən alətin səbəbi.

### 5.27 Kitty maskotu və Thread söhbəti (T-139, T-140, T-141)
Əmr sətrinin solundakı orb-un yerində `<kitty-2d>` veb komponenti (`web/src/vendor/kitty2d.js`, lisenziyası insan qərarını gözləyir) Main-in canlı vəziyyətini göstərir; klikləmək Thread panelini açır.

- **Vəziyyət maşını (`web/src/mainMood.ts`):**

| Vəziyyət | Nə zaman görünür | `aria-label` |
|---|---|---|
| `sleep` | Aktiv workspace-də Main kartı yoxdur və ya «Hamısını dayandır» basılıb | `Main: yatır` |
| `thinking` | Main-ə əmr göndərilib, hələ agent açmayıb | `Main: düşünür` |
| `working` | Main `spawn_agent` çağırıb və açdığı agentlər işləyir | `Main: işləyir` |
| `debug` | Main `read_terminal` çağırıb (~4 s, sonra əvvəlki vəziyyətə qayıdır) | `Main: yoxlayır` |
| `success` | Main-in açdığı agentlərin hamısı bitib və ya hesabat verib (~3 s, sonra `idle`) | `Main: bitirdi` |
| `error` | Main-in agenti xəta ilə çıxıb və ya Main «ALƏTSİZ»-dir | `Main: xəta` |
| `idle` | Main hazırdır, qalan hallar | `Main: hazırdır` |

- **Thread söhbəti (`web/src/components/Thread.tsx`, `web/src/thread.css`):**
  - Başlıqda böyük Kitty və bir sətirlik canlı vəziyyət görünür (məs. «3 agent işləyir: Backend, Frontend, Test», «Hamısı bitdi», «Sual gözləyir»).
  - İnsanın əmrləri sağda qabarcıq, agent hesabatları solda nişan və `done`/`waiting`/`exited` ikonu ilə qruplaşır («N hesabat» açılıb-bağlanır), saat ayırıcıları və boş vəziyyət var.
  - Main `ask_human` çağıranda sual həm zəngin altında, həm də Thread-də cavab düymələri və mətn sahəsi olan kart kimi görünür; birindən cavablananda və ya bağlananda o biri də sinxron bağlanır.
  - Main `reply` çağıranda cavab solda balon kimi, altında təklif düymələri ilə görünür (T-210). «Söhbət» filtri yalnız insanın yazdıqlarını və cavabları göstərir.
- **Ayar (`TopBar.tsx`):** tema düyməsinin yanındakı «Maskot» açarı (`orch.mascot` `localStorage`-da) söndürüləndə əmr sətrində klassik `.orb` qayıdır.
- **Yoxlama:** `web/e2e/kitty.mjs` (vəziyyət keçidləri, Thread başlığı, `ask_human` kartı, Maskot açarı), `web/e2e/thread.mjs` (sağ/sol söhbət, qruplaşma, filtrlər, tünd/açıq tema), `web/e2e/theme.mjs` (açıq temada Maskot düyməsi və Thread başlıq/status kontrastı ≥ 3:1).

### 5.28 Peşəkar prompt (T-218)
Sağ alətlər sütunundakı sehrli çubuq «Peşəkar prompt» panelini açır. Yalnız lokal lövhədə var.

1. Fikrini öz sözlərinlə yaz (8000 simvola qədər) və növünü seç: Ümumi, Kod, Xəta, Araşdırma, Dizayn.
2. «Hazırla» (Ctrl+Enter) onu quruluşlu prompta çevirir. «Dayandır» işi kəsir.
3. Nəticəni düzəlt, sonra «Main-ə göndər», «Kopyala» və ya «Saxla». Özbaşına heç nə göndərilmir.

- Promptu sənin öz `claude`-un yazır (`claude -p`, Sonnet modeli), yəni bu, Claude limitindən gedir. O, alətsiz, MCP-siz, boş qovluqda işləyir: layihəni oxumur, yalnız yazdığını görür. Vaxt limiti 120 saniyədir.
- Main-ə gedən mətn heç vaxt lövhə əmri kimi oxunmur. Main yoxdursa, bu promptla açılır.
- Qaralama və saxlanılanlar (ən çoxu 50) bu brauzerdə qalır.
- `PITWALL_PROMPT_CLI` `claude` əvəzinə başqa proqramı göstərir.

### 5.29 Cron: vaxtı gələndə işləyən işlər (T-219)
Sağ alətlər sütunundakı saatlı təqvim «Cron» panelini açır. Yalnız lokal lövhədə var. İş iki cür olur:

- **Main-ə tapşırıq:** mətn `[cron «ad»]: …` kimi workspace-in Main-inə yazılır. Main işləmirsə, iş buraxılır. Main sual verirsə, cavabı 5 dəqiqə gözləyir, sonra buraxılır: yazılan mətn sualı cavablandırardı.
- **Shell əmri:** layihə qovluğunda `sh -c` ilə işləyir. Limit 30 dəqiqədir, sonra başlatdığı hər şeylə birlikdə kəsilir. Çıxışın son 4 KiB-i və kodu saxlanılır.

Vaxt beş cron sahəsidir, kompüterin yerli saatı ilə: `dəqiqə saat gün ay həftə-günü`. `*`, siyahı (`1,15`), aralıq (`1-5`) və addım (`*/10`) olur; bazar 0 və ya 7-dir. Gün və həftə günü birlikdə verilibsə, biri uyğun gəlsə kifayətdir. Form növbəti üç vaxtı göstərir.

- Loop-dan ([§8](#8-handoff-yaddaş-və-loop-lar)) fərqi: iş konsola bağlı deyil, `cron.json`-da (lövhə faylının yanında, yalnız sahibi oxuyur) qalır və server yenidən başlayanda itmir. Səhifə bağlı olanda da işləyir.
- Kompüter yatanda və ya Pitwall bağlı olanda keçən vaxtlar sonradan işlədilmir.
- Eyni iş öz üstünə düşmür: əvvəlki davam edirsə, növbəti buraxılır. Ən çoxu 50 iş.
- `cron.json` oxunmursa, panel səbəbini deyir və faylın üstünə heç nə yazılmır.

### 5.30 Terminallar Pitwall-dan uzun yaşayır: tmux (T-220)
`PITWALL_TMUX=1` ilə `pitwall serve --local` hər terminalı Pitwall-un öz tmux serverində açır (`tmux -L pitwall-<port>`). Pitwall yenidən başlayanda, yenilənəndə və ya çökəndə Main və agentlər işləməyə davam edir. Növbəti server onları eyni id ilə, ekranı ilə birlikdə qaytarır.

- **Lazımdır:** tmux 3.8 və ya yeni. Yoxdursa, server jurnalda xəbərdarlıq edir və terminallar əvvəlki kimi serverlə bitir.
- **Adi terminaldan baxmaq:** `tmux -L pitwall-7777 ls`, sonra `tmux -L pitwall-7777 attach -t <id>`. Çıxmaq: `Ctrl+B`, sonra `D`.
- Kartı bağlamaq programı bitirir. Kompüter sönəndə və ya sistemdən çıxanda terminallar da bitir.
- Pitwall tmux ilə control mode-da (`tmux -C`) danışır: çıxış bayt-bayt olduğu kimi gəlir, ona görə kart, scrollback, loop və çıxış görüntüləyicisi dəyişmir. Yenidən başlayandan sonra tarixçədən son 5000 sətir qayıdır.
- systemd servisində tmux serveri `systemd-run --scope` ilə ayrıca başlayır: servis dayananda onunla birlikdə ölmür.
- `~/.tmux.conf` oxunmur. Terminalların içində `TMUX` və `PITWALL_TMUX` yoxdur: agentin başlatdığı sınaq lövhəsi arxasında terminal qoymur.
- **Yoxlama:** `cargo test -p pitwall-server --test tmux`. `PATH`-da uyğun tmux yoxdursa (və ya `PITWALL_TEST_TMUX` verilməyibsə), test bunu deyib keçir.

---

## 6. Tapşırıqlar və protokol

### Status keçidləri
```
todo ──claim_task──▶ in_progress ──finish_task──▶ review ──review_task(approve)──▶ done
  ▲                                                  │
  └──────────────── review_task(reject, qeyd) ◀──────┘
```
- **Ləğv (D-021).** Bitməmiş tapşırıq səbəblə `cancelled` olur. İnsan bunu lövhədən istənilən statusda edir (server rejimində root və adminlər). Planner isə yalnız todo-nu `cancel_task` ilə ləğv edir. Ləğv edilmiş tapşırığı heç kim götürmür, `depends_on`-da bitmiş sayılır, paneldə sütunların altında «Ləğv edilmiş» kimi qatlanır. API: `POST /api/tasks/{id}/cancel {reason}`. Lövhənin öz `Origin`-i tələb olunur.
- Hər keçid günün jurnal faylına (`obsidian/Jurnal/<YYYY-MM-DD>.md`, «Agent qeydləri» bölməsinə) avtomatik yazılır.
- Agent öz işini review edə bilməz. Agentin işini insan lövhədən və ya `reviewer` rollu başqa agent qəbul edir.
- **Server rejimində son söz insanındır (D-021).** Agentin `approve`-u tapşırığı done etmir: tapşırıq review-da qalır, frontmatter-ə `reviewed_by: <agent>` yazılır, Review bölməsinə «yoxladı, qəbulu insanındır» düşür. Kartda «<agent> yoxladı» nişanı görünür. Agentin `reject`-i isə əvvəlki kimi tapşırığı todo-ya qaytarır və `reviewed_by`-ı silir. Lövhədən qəbul və rədd (`POST /api/tasks/{id}/review`) yalnız root və adminlərindir, üzv 403 alır. Lokal rejimdə agentin təsdiqi əvvəlki kimi done edir.
- Panelin «Review» sütununda seçim qutuları və «Hamısı» var: «Qəbul et (N)» seçilən tapşırıqları bir kliklə qəbul edir.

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
- Kart seçilməyibsə və workspace-də Main yoxdursa, əmr sətrinə yazılan tapşırıq «Main» kartını açır. Main icazə soruşmadan işləyir (Claude Code-da `--dangerously-skip-permissions`, Codex-də `--dangerously-bypass-approvals-and-sandbox`). Kartın başlığında MAIN nişanı olur.
- **Hansı CLI (T-108):** əmr sətrində orb-un yanındakı «Main» düyməsi (agentin loqosu ilə) menyu açır. Menyuda kataloqdakı agentlər var, shell-dən başqa. Default Claude Code-dur.
  - Quraşdırılmayan agent sönülüdür, «quraşdırılmayıb» yazılır. Seçim brauzerin `localStorage`-ında (`pitwall.mainAgent`) qalır.
  - Workspace-də Main artıq varsa, o öz CLI-ı ilə qalır və mətnlər ona getməyə davam edir. Seçimi dəyişəndə toast bunu deyir; yeni seçim növbəti Main-də (indikini bağlayanda və ya başqa workspace-də) işləyir. Menyuda işləyən Main-in agenti «işləyir» nişanı alır.
  - Main-in təlimatı agentin adı ilə `pitwall connect <agent> --apply` deyir. `pitwall connect` yalnız claude, agy və codex-i tanıyır; başqa CLI üçün menyu «Lövhə alətlərini ona özün qoşmalısan» yazır, təlimat da bunu deyir.
  - Lövhədə adlar unikaldır, ona görə ikinci workspace-in Main-i «Main 1» adlanır.
- **Alətsiz Main (T-111, S-46):** Main-in CLI-ı lövhə alətlərinə qoşulmayıbsa, kartın başlığında MAIN-in yanında sarı «ALƏTSİZ» nişanı çıxır. Əvvəl bunu yalnız Main-in öz sözlərindən bilmək olurdu.
  - **Necə bilinir:** CLI-da Pitwall-ın MCP serveri varsa, CLI açılan kimi `/mcp`-yə müraciət edir. Server hər qəbul olunan sorğunu yadda saxlayır (`pitwall_mcp::Seen`): agentin adı üzrə, `X-Pitwall-Session` varsa həm də terminal üzrə.
  - `GET /api/sessions` hər sessiyaya `tools` verir:
    - `yes`: bu terminaldan sorğu gəlib. Terminalını deməyən CLI-lar (agy, codex) üçün terminal açılandan sonra eyni agentin token-i ilə sorğu gəlməsi kifayətdir. Terminalını deyən agentdə (claude) yalnız öz terminalının sorğusu sayılır.
    - `waiting`: terminal `PITWALL_MCP_GRACE_MS` (default 20 000 ms) əvvəl açılıb.
    - `no`: heç bir sorğu gəlməyib.
    - `off`: serverdə `/mcp` yoxdur (tapşırıq qovluğu tapılmayıb).
  - Nişan yalnız `no` və `off`-da çıxır. Onun title-ı düzəlişi deyir:
    - claude, agy, codex: «`pitwall connect <agent> --apply` işlət, sonra kartı yenidən başlat»;
    - kataloqdakı başqa CLI: MCP ünvanını və `pitwall token <agent>`-i əl ilə əlavə et;
    - `off`: layihədə `pitwall init`, sonra `pitwall serve`-i yenidən başlat.
  - Nişana klik əmri buferə köçürür, nişan 1.5 s «KÖÇÜRÜLDÜ» yazır.
  - Yoxlama: `main.mjs`, qısa grace ilə (3 s). Saxta Claude Main `/mcp`-yə getmir, nişan çıxır, title «pitwall connect claude --apply» deyir, klik köçürür. Main-in terminalı ilə `board_status` çağırılandan sonra nişan gedir. Codex Main-in nişanı «pitwall connect codex --apply» deyir. Rust: `tools_of` (vaxt, agent adı, başlıq) və `/api/sessions`-in inteqrasiya testi.
  - Yoxlama: `web/e2e/main.mjs`. Menyu: Claude Code seçilib və «işləyir», quraşdırılmayan agent (bu maşında `gemini`) sönülü, shell yoxdur. Claude Main varkən Codex seçiləndə toast çıxır və mətn yenə Claude Main-ə gedir. Reload-dan sonra seçim qalır. Yeni workspace-də tapşırıq Codex Main açır, təlimat «pitwall connect codex --apply» deyir.
- Main hazır olanda tapşırıq ona qısa təlimatla yazılır: işi təkbaşına görmə, hissələrə böl, hər hissə üçün `spawn_agent` ilə rol adlı agent aç, onları izlə, nəticəni birləşdir və yekun yaz.
- Sonrakı mətnlər eyni Main-ə təlimatsız gedir. Kart seçilibsə, mətn seçilmiş karta gedir. Main dayanıbsa, lövhə onu göstərir və «Yenidən başlat» istəyir.
- Main-in `spawn_agent` ilə açdığı agentlər də icazə soruşmadan açılır, lövhədəki YOLO sönük olsa belə. Bunu yalnız `yolo: false` dəyişir. Adi lider üçün qayda əvvəlki kimidir: icazəsiz işləmə yalnız YOLO açıq olanda.
- `board_status` Main-ə rolunu və bu qaydanı deyir. Bayraq lövhə faylında `orch.main: true` kimi saxlanır.
- Main-in alt-agent aça bilməsi üçün onun CLI-ı lövhə alətlərinə qoşulmalıdır: `pitwall connect claude --apply` (və ya `agy`, `codex`). Alətlər yoxdursa, Main təlimata görə bunu dərhal deyir.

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
| `pitwall-cli` | `pitwall serve`, `pitwall connect`, `pitwall token`, `pitwall init` |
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
| Brauzer `localStorage`, `pitwall.*` | İnterfeys dili, səs mühərriki, Main agentinin CLI-ı (`pitwall.mainAgent`) |
| `~/.local/share/pitwall/whisper/` | `whisper-cli` və `ggml-<model>.bin` (`scripts/install-whisper.sh`); `PITWALL_WHISPER_DIR` dəyişir |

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
| `GET /api/sessions` · `POST /api/sessions` | Terminal sessiyaları; yenisi `{agent, cols, rows, cwd, yolo, resume}` ilə açılır. Siyahıda hər sessiyanın `tools`-u var: `yes`, `waiting`, `no`, `off` (T-111) |
| `DELETE /api/sessions/{id}` | Sessiyanı bağlayır |
| `POST /api/sessions/{id}/input` | Terminala mətn yazır, istəyə görə Enter də basır |
| `POST /api/sessions/{id}/signal` | Siqnal: `INT`, `STOP`, `CONT` |
| `GET /api/sessions/{id}/screen?lines=` | Ekranın son sətirləri mətn kimi: `{id, text}`. `lines` 1–60, default 12. |
| `GET /ws/term?…` | Terminalın WebSocket axını |
| `GET /api/board` · `PUT /api/board?project=` | Açıq layihənin lövhəsi, versiyası `ETag`-dədir. `PUT` `If-Match` ilə gəlib versiya dəyişibsə, `412` alır (§5.22). `project` açıq layihə deyilsə, `PUT` `409` alır. |
| `GET /api/speech` · `POST /api/speech?lang=` | Whisper: vəziyyət və ya səsdən mətn, `{text}` ([§5.26](#526-whisper-ilə-səslə-yazmaq-t-106)). Gövdə ≤8 MiB. |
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
| `POST /api/prompt` | `{text, kind}` → `{prompt}`: qaralamadan peşəkar prompt ([§5.28](#528-peşəkar-prompt-t-218)). `kind`: `general`, `code`, `bug`, `research`, `design`. `claude` yoxdursa `503`, xəta verirsə `502`, ikisi artıq yazılırsa `429`. Yalnız lokal rejim. |
| `GET /api/cron` · `POST /api/cron` | Cron işləri ([§5.29](#529-cron-vaxtı-gələndə-işləyən-işlər-t-219)): `{name, schedule, action, text, workspace, enabled}`, `action`: `main` və ya `shell`. Yalnız lokal rejim. |
| `PUT` · `DELETE /api/cron/{id}` | İşi dəyişir və ya silir (işləyirsə, kəsir) |
| `POST` · `DELETE /api/cron/{id}/run` | İndi işlədir (`202`) və ya dayandırır |
| `GET /api/cron/next?schedule=` | Növbəti üç vaxt: `{next_ms}`; səhv cədvəl üçün `400` |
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
| `review_task {id, verdict, note}` | `approve` tapşırığı done edir (server rejimində «yoxladı» kimi işarələyir, done-u insan edir), `reject` todo-ya qaytarır. Öz işini review etmək olmur. |
| `cancel_task {id, reason}` | Yalnız planner. Todo tapşırığı səbəblə ləğv edir (`cancelled`). |

**Lövhə alətləri** yalnız server lövhə ilə işləyəndə verilir:

| Alət | Nə edir |
|---|---|
| `board_status` | Sənin kartın, workspace-dəki kartlar (ad, agent, vəziyyət), kim kimə bağlıdır, hansı agentləri açmaq olar |
| `spawn_agent {agent, name, prompt?, yolo?}` | Yanında yeni agent kartı açır: sənə bağlı, `name` ilə (rola görə) adlanmış. `prompt` hazır olanda terminala yazılır. |
| `stop_agent {name}` | Agentin prosesini bitirir və kartı götürür. Öz kartını dayandırmaq olmur. |
| `send_message {to, text}` | Sənə naqillə bağlı agentin terminalına mesaj yazır və Enter basır. İnsan orada yazırsa, mesaj o susana qədər növbədə gözləyir (T-186). Başqa üzvün agentinə saatda 30 mesaj gedə bilər; sahibi kartda «Mesaj qəbul etmirəm» seçibsə, heç biri getmir (T-187) |
| `open_web {url, name?}` | Kartının yanında veb plitə açır (məs. `http://localhost:5173`) |
| `ask_human {question, options}` | Zəngdə sual göstərir (variantlarla və ya boş siyahı ilə sərbəst cavab). Cavab terminala `[insan]: …` kimi gəlir. |
| `reply {text, suggestions?}` | Cavabı Thread-ə yazır, ən çoxu 4 təklif düyməsi ilə. Klik təklifi sənin terminalına insanın əmri kimi yazır. Cavab gözləmir. |
| `say {text}` | Agent indi nə etdiyini bir sətirlə deyir (ən çoxu 120 simvol), məsələn «App.tsx oxuyuram». Bütün rollarda var. Cavab gözləmir; səhifə bağlıdırsa itir, növbəyə düşmür (T-213). |
| `read_terminal {name, lines?}` | Agentin ekranını mətn kimi oxuyur |

---

## 13. Təhlükəsizlik
- **Şəbəkə:** server yalnız `127.0.0.1`-də dinləyir. Başqa kompüterdən daxil olmaq mümkün deyil.
- **Same-origin:** `/api/*` və `/ws/term` yalnız lövhənin öz səhifəsindən qəbul olunur. Bu, açıq başqa saytın terminallarına yazmasının qarşısını alır.
- **MCP:** hər sorğu `Authorization: Bearer <token>` tələb edir. Token agentin adını və rollarını müəyyən edir. `X-Pitwall-Session` yalnız hex və `-` ola bilər, ən çox 64 simvol.
- **Sirlər:** fayl ağacı və «Sənədlər» sirr kimi görünən adları (`.env`, açarlar, tokenlər) göstərmir və açmır. Tokenlər yalnız `agents.yaml`-dadır.
- **Vault-a yazmaq:** yalnız mövcud `.md` qeydinə, versiya yoxlaması ilə və atomik yazılır. Tapşırıq və jurnal qovluqlarına lövhədən yazmaq olmur.
- **Səs:** yazı yalnız `pitwall serve`-ə gedir, müvəqqəti qovluqda oxunur və silinir. whisper.cpp və model bu maşındadır, kənara heç nə göndərilmir.
- **YOLO** agentlərə icazəsiz fayl dəyişmək və əmr işlətmək imkanı verir. Onu yalnız etibar etdiyin layihədə aç.

---

## 14. Yoxlama və inkişaf
```sh
cargo test --workspace                                 # 173 test
cargo clippy --workspace --all-targets -- -D warnings
npm --prefix web run build
npm --prefix web run e2e                               # 54 Playwright ssenarisi
```
- e2e üçün Chromium lazımdır: `npx playwright install chromium`.
- Hər ssenari öz portunda (7754–7813), müvəqqəti lövhə və vault ilə işləyir; 7777-yə toxunmur.
- Harness hər serverə boş `PITWALL_WHISPER_DIR` verir (T-107). Yoxsa server maşında quraşdırılmış Whisper-i tapar və `speech.mjs`-in «tanıma yoxdursa mikrofon sönülüdür» addımı maşından asılı olar. `whisper.mjs` öz `PITWALL_WHISPER_CLI` / `PITWALL_WHISPER_MODEL`-ini verir.
- Klikdən sonra dəyişən hər şeyi `until` ilə gözlə, bir dəfə baxma: xətt kartdan bir kadr gec silinir (S-97, `layers`). Uzun gözləmə düşəndə xəta mətni səbəbi göstərsin: `handoff` 45 s gözləyir və düşəndə faylın olub-olmadığını və Backend-in ekranının sonunu yazır (S-99, T-103).
- Harness (`web/e2e/harness.mjs`) brauzeri `az-AZ` dilində açır, çünki interfeys dili seçilməyibsə brauzerin dilinə uyğun gəlir. Brauzeri özü açan ssenari də `locale: 'az-AZ'` verməlidir (`rename`, `twotabs`; T-100). Verməsə Playwright-ın default-u `en-US` olur, səhifə ingiliscə açılır və Azərbaycanca mətnləri gözləyən addımlar düşür.
- `board` T-119-dan (S-114) harness-dədir. Əvvəl serveri özü açırdı və harness-in qorumaları onda yox idi:
  - lövhənin yuxarı panelində bu maşının real CLI istifadəsi görünürdü;
  - claude qurulu olanda real claude CLI kartda işə düşürdü;
  - Whisper ev qovluğundan oxunurdu;
  - məşğul port yoxlanmırdı.

  İndi saxta claude ilə işləyir və boş istifadə qovluğunda yuxarı paneldə istifadə yazısı olmadığını yoxlayır.
- Terminala yazmaq üçün `typeIn(card, text)` (T-123, S-117): kartı seçir, yazır, son yazılan sətrin terminalda görünməsini gözləyir.
  - `quickAdd` yeni terminala fokus vermir. Ondan sonra birbaşa `page.keyboard.type` edilsə, hərflər lövhəyə alət qısayolu kimi gedir. Məsələn, `cat`-dakı T son agentin (Shell) yerləşdirmə rejimini açır, shell isə heç nə almır.
  - Shell-in cavabını oxumayan yoxlama bu halda da keçirdi: `docs.mjs` (`cat\n`) və T-120-yə qədər `theme.mjs` belə idi.
- `status.mjs`-də sualın tanınması 9 s gözlənilir, «quiet again» kimi (T-123, S-118). Sual ekran sakitləşəndən sonra tanınır. 5 s yüklü maşında bir dəfə çatmadı.
- e2e-dən əvvəl `npm --prefix web run build`, sonra `cargo build -p pitwall-cli` lazımdır. Sıra vacibdir: `embedded` ssenarisi binarın içindəki lövhəni yoxlayır. e2e gedərkən onları yenidən işlətmə.
- Köhnə build ilə test işləmir (T-130, S-121). Ssenari başlamazdan əvvəl harness (`staleBuild`) iki şeyi yoxlayır:
  - `web/dist/index.html` `web/src`-in (və `web/index.html`-in) ən təzə faylından köhnədirsə, ssenari düşür: «web/dist is older than web/src: run «npm --prefix web run build»».
  - `target/debug/pitwall` `crates/**/*.rs`, `Cargo.toml`-lardan köhnədirsə, «… older than crates/» ilə düşür.
  - Əvvəl build TS xətası ilə düşəndə test köhnə `dist` ilə «keçirdi» və neqativ yoxlama yalandan təsdiqlənirdi (T-128). `ORCH_E2E_STALE_OK=1` yoxlamanı söndürür. Öz `webDir`-i olan ssenaridə yalnız binar yoxlanılır.
- Kontrast `contrastOf(locator, { icon })` ilə ölçülür (T-133, S-123). Köməkçi elementin çəkdiyi ikonun (`icon` seçici, `null` olanda öz mətni) rəngini götürür, altındakı fonları ilk qeyri-şəffaf fona qədər qarışdırır və WCAG nisbətini qaytarır.
  - `rgb()` və `color(srgb …)` formatlarının ikisini də oxuyur. Chrome `color-mix` rəngini ikincisi kimi, 0–1 dəyərlərlə verir.
  - `theme.mjs` (alətlər) və `catalog.mjs` (agent nişanları) bu köməkçini işlədir. Əvvəl hər birinin öz kopyası var idi, `theme.mjs`-dəki ikinci formatı oxumurdu.
  - `theme.mjs` köməkçinin özünü də yoxlayır: qara fonda ağ rəng, `rgb()` və `color-mix` kimi, 21:1 olmalıdır. Miqyas pozulanda bu addım «1:1» ilə düşür.
- Ssenarinin şəkil qovluğu (`/tmp/orch-e2e-shots/<ad>/`) ssenari başlayanda boşaldılır (T-130, S-119). Əvvəlki uğursuz cəhdin şəkli yenilərin yanında qalmır. 54 ssenarinin adı təkrarlanmır.
- Tək ssenari: `node web/e2e/docs.mjs`. Bir neçəsi: `node web/e2e/run.mjs waiting mission`. Ekran görüntüləri üçün `ORCH_E2E_SHOTS=<qovluq>` dəyişənini ver.
- Zənciri `web/e2e/run.mjs` işlədir. Düşən ssenari bir dəfə təkrarlanır. Təkrarda keçən yekunda «FLAKY» kimi göstərilir və zənciri dayandırmır. İki dəfə düşən zənciri çıxış kodu 1 ilə bitirir. Yekun sətri belədir: `e2e: N passed, N flaky, N failed`. Təkrarı söndürmək üçün `ORCH_E2E_RETRIES=0` ver. FLAKY çıxan ssenari düzəldilməlidir, onu görməzdən gəlmə.
- Hər ssenarinin vaxt limiti var: `ORCH_E2E_TIMEOUT` saniyə, default 360 (T-109, S-100). Limit keçəndə ssenari SIGTERM alır: harness brauzeri, serveri və müvəqqəti qovluğu bağlayıb «ended from outside» ilə çıxır. 5 s sonra bütün proses qrupu SIGKILL alır. Bu cəhd düşmüş sayılır, retry qaydası qalır. Ssenari öz proses qrupundadır, ona görə Ctrl+C-ni `run.mjs` ona ötürür və dövrü dayandırır.
- Harness serveri açmazdan əvvəl portu yoxlayır (T-109, S-104). Portda başqa nə isə dinləyirsə, ssenari dərhal `port N is taken` ilə düşür. Əvvəllər test başqa serverə qarşı gedirdi və uzaq yerdə düşürdü: 16 dekabrda `board` (7790) əl ilə açılmış serverə görə düşdü. Server qalxmadan çıxsa, xəta onun çıxış kodunu deyir. Əl ilə server açanda 7753–7813 xaricində port işlət.
- Dev rejimi: `npm --prefix web run dev` (`http://127.0.0.1:5173`). API üçün `pitwall serve --local` ayrıca işləməlidir.
- README-nin görüntüləri (`docs/media/*.png`) `node web/e2e/showcase.mjs` ilə çəkilir. Skript zəncirə daxil deyil. Agentlərin yerinə iş jurnalı çap edən skriptlər işləyir, real CLI işə düşmür və token xərclənmir. Lövhə müvəqqəti, server isə `pitwall` adlı müvəqqəti qovluqda işləyir.

---

## 15. Problemlərin həlli
| Problem | Səbəb | Həll |
|---|---|---|
| Agent `tasks` alətlərini görmür | Qoşulmayıb və ya server işləmir | `pitwall serve --local`, sonra `pitwall connect <agent> --apply`; agenti yenidən başlat |
| «task folder not found; the MCP task tools are off» | Layihədə `obsidian/Tapşırıqlar` yoxdur | Layihənin kökündə `pitwall init`, sonra serveri yenidən başlat |
| `401` / «send Authorization: Bearer» | Token yoxdur və ya köhnədir | `export PITWALL_TOKEN="$(pitwall token <agent>)"`, `connect`-i təkrarla |
| «board is not open in a browser» | Lövhə alətlərini səhifə yerinə yetirir | `http://127.0.0.1:7777`-ni aç, səhifəni yenilə |
| Lider agent workspace-i tapmır | `X-Pitwall-Session` başlığı yoxdur | `pitwall connect claude --apply`-ı yenidən işlət |
| Yeni funksiyalar (zəng, «Sənədlər») görünmür | Səhifə köhnə build-dədir | Səhifəni yenilə; server dəyişibsə, `pitwall serve`-i yenidən başlat |
| agy hər `tasks/…` alətindən əvvəl «Allow calling this tool?» soruşur | Pitwall alətləri agy-nin icazə siyahısında yoxdur | `pitwall connect agy --apply`, sonra agy kartını yenidən başlat. Açıq menyuya cavab ver (1 və ya 3). |
| İcazə gözləyən kart «HAZIR» deyir | CLI-ın sual mətni tanınmır | Mətni `web/src/status.ts`-dəki `WAITING_PATTERNS`-ə əlavə et; agy-nin «Allow calling this tool?» menyusu artıq tanınır |
| Agent kartı solğundur | CLI `PATH`-da yoxdur | CLI-ı quraşdır və ya «Bütün agentlər»də öz əmrini yaz |
| Terminal açılmır, env çatmır | `pitwall serve` başqa mühitdən işə salınıb | Serveri adi terminaldan işə sal |
| Səs düyməsi sönülüdür | Brauzerdə Web Speech API yoxdur, Whisper da yoxdur | `scripts/install-whisper.sh`, sonra `pitwall serve`-i yenidən başlat; və ya Chrome/Edge. Düymənin `title`-ı nəyin çatmadığını deyir |
| «Səs mətnə çevrilmədi: …» | `ffmpeg` və ya `whisper-cli` düşdü | Mətndəki səbəbə bax; serverin logunda `request refused` sətri var |
| «Sənədlər»də «dəyişib; saxlanmadı» | Qeyd sən redaktə edərkən dəyişib | «Yenidən yüklə», sonra dəyişikliyini təkrarla |
| Terminal gözlənilən qovluqda açılmır | Başqa layihə açıqdır | Yuxarı paneldəki repo seçiminə bax, lazım olan repo-nu aç |
| «Başqa layihə açılıb: səhifə yenilənir» | Başqa tabda başqa repo açılıb | Səhifə özü yenilənir; lövhə açıq repo-nunkudur |
| İstifadə paneli «Loglar oxunur…» deyir | İlk oxuma: loglar böyükdür | Bir neçə saniyə gözlə; sonra keşdən oxunur |
| İstifadə etiketi görünmür | CLI-ın logu yoxdur və ya son 14 gündə işlənməyib | Paneldə «Log tapılmadı» yazısına bax |
| Disk dolur | `target/debug` böyüyür | `cargo clean` və ya `target/debug/incremental`-ı sil |
| Lövhə «Runner qoşulmayıb» deyir, terminal açılmır (`409`) | Üzvün kompüterində `pitwall-runner` işləmir | Üzvlər panelindəki əmrlə runner-i işə sal: `pitwall-runner --server https://…`, token `runner.toml`-da |
| Runner «refused» deyib çıxır | Token səhvdir, yenilənib və ya üzv silinib | Root «Üzvlər»də tokeni yeniləyir, üzv onu `runner.toml`-a yazır |

---

## 16. Məhdudiyyətlər
- Server rejimində:
  - Windows runner-ində «dayandır» və «davam et» siqnalları yoxdur (server `400` qaytarır);
  - runner prosesi dayananda onun terminalları da bağlanır, yalnız server restart-ından sağ çıxırlar;
  - worktree-lər avtomatik silinmir (`git worktree remove` ilə əl ilə).
- Lövhə alətləri üçün səhifə açıq olmalıdır.
- Hələ yoxdur:
  - Agentin özünün loop yaratması (MCP) və loop-ların server yenidən başlayanda saxlanması;
  - agy-nin token sayı (logu protobuf-dadır), istifadə limitinin özü (yalnız logdan təxmin);
  - qlobal yaddaş;
  - «yalnız bir agent görüm» fokus rejimi.
- Açıq işlər: GitHub Issues. Açıq suallar: `obsidian/Plan/Açıq suallar.md`.
- Lisenziya: `MIT OR Apache-2.0`, istifadəçinin seçimi (D-013). Müəllif: Gadim Gadimov.
