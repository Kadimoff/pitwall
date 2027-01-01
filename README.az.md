<div align="center">

# Pitwall

**Kodlaşdırma agentlərin üçün pit wall.**
Claude Code, Codex, Antigravity və adi shell-lər bir sonsuz lövhədə, yan-yana.
Real terminallar, MCP ilə ortaq tapşırıq lövhəsi və öz komandasını özü quran əsas agent:
öz kompüterində və ya bütün komandanla bir serverdə.

[Tez başla](#tez-başla) · [Nə bacarır](#nə-bacarır) · [Komanda rejimi](#komanda-rejimi) · [Necə işləyir](#necə-işləyir) · [Tapşırıqlar](#tapşırıq-lövhəsi) · [Texniki sənəd](docs/texniki-s%C9%99n%C9%99d.md) · [English](README.md)

<img src="docs/media/board.png" alt="Pitwall lövhəsi: Claude Code, Codex və Antigravity terminallarına bağlı əsas agent, canlı tapşırıq lövhəsi və missiya xəritəsi" width="100%">

</div>

---

Beş terminal tabında beş agent. Biri icazə soruşur, amma hansı olduğunu bilmirsən. Biri on dəqiqə
əvvəl bitirib. İkisi eyni faylı dəyişir.

**Pitwall hamısını görə biləcəyin bir lövhəyə yığır.** Hər agent yaxınlaşdırıla bilən kanvada real
terminalda işləyir. *Main* agentinə nə istədiyini deyirsən: o, komanda yoldaşlarını özü açır, onlara
iş verir və onları izləyir. Ya da `@ad` ilə bir agentə özün yazırsan. Agentlər işi bir-birinə
Markdown fayllarından ibarət tapşırıq lövhəsi ilə ötürür və bir-birinə qrafa çevrilən qeydlər
yazırlar.

Tək işləmək üçün `pitwall serve --local` kifayətdir. Komanda üçün bir server qurulur: hər kəsin
agentləri öz kompüterində işləyir, hamı eyni lövhəyə baxır.

Pitwall modeli özü çağırmır: API açarı və əlavə LLM hesabı yoxdur. Artıq işlətdiyin CLI-ları sənin
kompüterində idarə edir.

## Nə bacarır

**Real terminallardan lövhə**
- Claude Code, Codex, Antigravity (`agy`), istənilən shell və ya öz əmrin: hər kart real PTY-dir.
  Səhifəni yenilə və ya tabı bağla: proseslər işləyir, lövhə geri gəlir.
- Kartın başlığı agentin nə etdiyini göstərir: *işləyir*, *səni gözləyir*, *hazır*, *bitib*.
  Bitmiş agent son söhbətini bir kliklə davam etdirir.
- **Səni gözləyir:** çip sual verən və ya icazə istəyən agentləri sayır. <kbd>N</kbd> növbətisinə
  keçir, bütün workspace-lər üzrə.
- **Hər karta öz git worktree-si.** Agent kartı öz worktree-sində və branch-ında açılır, ona görə
  iki agent eyni checkout-u dəyişmir. Kart öz branch-ını, `main`-dən nə qədər fərqləndiyini,
  dəyişdirdiyi faylları və commit-lərini göstərir. Başqa kart eyni faylları dəyişəndə xəbərdarlıq
  edir.

**Komandanı Main ilə idarə et**
- **Komanda çubuğu Main-ə yazır.** Hansı kart seçilmiş olsa da, yazdığın mətn workspace-in *Main*
  agentinə gedir. Main yoxdursa, açılır. Main işi bölür və MCP ilə lövhə alətlərini çağırır:
  `spawn_agent`, `send_message`, `read_terminal`, `open_web`, `stop_agent`, sənə sualı olanda isə
  `ask_human`. Main əvvəlcə Claude Code-dur. Çubuğun solundakı çip onu Antigravity, Codex və ya
  quraşdırılmış başqa CLI ilə əvəz edir.
- Bir karta özün yazmaq üçün `@ad` yaz. Qalanını kiçik əmr dili edir: `@backend testi düzəlt`,
  `spawn 2 codex`, `pause all`, `status`, `kim bitirdi`, `@api handoff codex`. Səhv yazılmış ad heç
  yerə göndərilmir: Pitwall ən yaxın kart adını təklif edir.
- **Orkestrator:** kartları orkestrator kartına tel ilə bağla, onun öz sətrinə yazılan hər şey
  bağlı agentlərin hamısına gedir. İşləyən agentlərə gedən tellərdə elektrik işığı axır.
- **Thread** Main ilə söhbət kimi oxunur: sənin sözlərin sağda, agentlərin əmrləri və hesabatları
  solda. Təkrarlanan hesabat bir sətirdə toplanır (×5). «Danışıq» filtri yalnız agentlərin
  bir-birinə yazdıqlarını və nə etdiklərini göstərir. Layihə üzrə saxlanılır.
- **Söhbət kartı və nitq balonları:** agent kartı söhbətlə açılır: pişiyi, vəziyyəti və son qısa
  mesajları. Bir klik terminalı göstərir, kart seçimini yadda saxlayır. Agent hər addımını bir
  sətirlə deyir (`say`) və o, kartın üstündə balon kimi çıxır. Agentdən agentə gedən mesaj tel
  boyunca o biri karta axır. Agent səni gözləyəndə «Cavab ver» terminalı açır və kursoru ora qoyur.

**Agentlərin ortaq tapşırıq lövhəsi**
- Tapşırıqlar Obsidian vault-dakı frontmatter-li adi Markdown fayllarıdır. Agentlər onları MCP
  alətləri ilə `create`, `claim`, `finish` və `review` edir. İnsanlar eyni faylları Obsidian-da
  oxuyur.
- Rollar və review qapısı: agent öz işini heç vaxt qəbul edə bilmir, iki agent eyni tapşırığı
  götürə bilmir. Təhvil verilən tapşırığa kartın dəyişiklikləri özü yazılır.
- Lövhədə cari workspace üzrə canlı kanban. Bir neçə review-u birdən qəbul et, birini səbəb
  yazıb geri qaytar, lazım olmayan tapşırığı ləğv et.

**Beyinə çevrilən qeydlər**
- Hər workspace-in ortaq qeydləri var. Agentlər işə başlamazdan əvvəl onları oxuyur, nə etdiklərini
  və nə qərar verdiklərini yazır: `write_note`, `read_notes`, `read_note`, `link_notes`. Qeydlər
  yalnız əlavə olunan Obsidian fayllarıdır, heç kim başqasının yazdığını dəyişmir.
- **Beyin** görünüşü onları Obsidian-dakı kimi qraf şəklində göstərir: qeydlər, onların adını
  çəkdiyi tapşırıqlar, yazanlar və hələ yazılmamış qeydlərə `[[keçidlər]]`. Ən çox bağlantısı olan
  qeyd ən böyükdür. Üstünə gələndə qonşuları işıqlanır, klikləyəndə açılır.

**Tətbiqin onu quran agentlərin yanında**
- **Önizləmə:** terminal `http://localhost:5173` yazanda başlığında düymə çıxır. Klik səhifəni
  yanındakı veb kartda açır, sonrakı ünvanlar həmin kartda mini tab olur.
- İstənilən veb kartı terminala tel ilə bağla: kart həmin terminalın dev server-ini göstərir, yeni
  səhifələri də özü açır.
- **Repo kartı** (komanda rejimi): workspace-in repo-su kanvada canlı görünür, *sənin öz*
  klonundan oxunur: branch, önə/geri, commit edilməmiş fayllar, son commit-lər və fayl ağacı.
  Onu Main-ə bağla, Main-in açdığı işçilər həmin repo-da açılsın.

**Hər şeyi gör**
- **Missiya xəritəsi:** hər orkestrator, qrup və terminal ağac kimi. Axtarış, vəziyyətə görə
  süzgəc. Sətrə klik inspektoru açır: agentin cari tapşırığı, son əmri və ekranının aşağısı.
- **İstifadə sayğacları:** CLI-lar üzrə tokenlər və limit pəncərələri, CLI-ların öz lokal
  loglarından. Logdan yalnız rəqəmlər çıxır, danışılanlar yox.
- **Çıxış görüntüləyicisi**, **loop-lar** (`0 failed` görünənə qədər əmri təkrar göndər),
  **handoff** (bir agent xülasə yazır, yenisi davam edir), ortaq **yaddaş** qeydləri.

**Ətrafında ağ lövhə**
- Qeydlər, checklist-lər, fiqurlar, oxlar, qələm, şəkillər, rollu qruplar və canlı **veb
  plitələri**.
- Tab kimi workspace-lər, bir workspace-də bir neçə repo, düzləmə xətləri, kopyala-yapışdır, tək
  düymə alətləri (<kbd>V</kbd> <kbd>T</kbd> <kbd>P</kbd> <kbd>E</kbd> <kbd>X</kbd>), pinch və üç
  barmaqla zoom, açıq və tünd tema, səslə yazmaq (brauzerin öz tanıması və ya Firefox-da sənin
  kompüterindəki Whisper).
- Lövhə [JSON Canvas](https://jsoncanvas.org) faylıdır, Obsidian-da da açılır.

## Tez başla

Tələblər: Linux, Rust 1.89+, Node.js 20.19+ və ya 22.12+, `PATH`-da işlətmək istədiyin agent
CLI-ları (`claude`, `codex`, `agy`).

```sh
git clone https://github.com/Kadimoff/pitwall && cd pitwall
npm --prefix web ci && npm --prefix web run build      # lövhə interfeysi
cargo run --release -p pitwall-cli -- serve --local    # http://127.0.0.1:7777
```

**http://127.0.0.1:7777** aç, soldakı paneldən agent seç və lövhəyə klik et. Ya da komanda
çubuğuna tapşırığı yaz, qalanını Main etsin. Başqa repo-da işləmək üçün onu ev ekranından (ev
ikonu) aç: yeni terminallar həmin qovluqda açılır və onun öz lövhəsi olur.

> [!NOTE]
> `pitwall serve`-i agentin içindən yox, adi terminaldan işə sal. İnterfeys Azərbaycanca və
> ingiliscədir: brauzerin dilinə uyğun açılır, Ayarlarda (sağ yuxarıdakı dişli) istədiyini seçmək
> olar.

### Agentləri tapşırıq lövhəsinə qoşmaq

Server işləyərkən hər CLI-ı bir dəfə qoş. `--apply` olmadan əmr yalnız nəyi dəyişəcəyini göstərir.

```sh
pitwall connect claude --apply     # Claude Code
pitwall connect codex --apply      # Codex
pitwall connect agy --apply        # Antigravity CLI
```

Tokenlər `~/.config/pitwall/agents.yaml`-a (`600`) yazılır, repoya və vault-a heç vaxt düşmür.
Sonra lövhədəki agentə de: *«növbəti tapşırığını götür»*. Qaydalar: [`AGENTS.md`](AGENTS.md) və
[`obsidian/Proses/Agent protokolu.md`](obsidian/Proses/Agent%20protokolu.md).

### Səslə yazmaq

Komanda çubuğundakı mikrofon brauzerin öz səs tanımasını işlədir (Chrome, Edge, Safari). Firefox
və LibreWolf-da bu yoxdur. Orada səsi `pitwall serve` özü
[whisper.cpp](https://github.com/ggml-org/whisper.cpp) ilə mətnə çevirir. Hər şey bu kompüterdə
qalır:

```sh
scripts/install-whisper.sh          # whisper-cli-ı build edir, small modelini yükləyir (~470 MB)
scripts/install-whisper.sh medium   # Azərbaycanca daha dəqiq, ~1.5 GB və daha yavaş
```

Lazımdır: `git`, `cmake`, C++ kompilyatoru, `curl`, `ffmpeg`. Qovluq:
`~/.local/share/pitwall/whisper`. Sonra `pitwall serve`-i yenidən başlat. Danış, dayan: sözlər
sahəyə düşür (small modeli 4 nüvədə ~10 s). Mühərriki Ayarlar → «Səs tanıma» seçir. Öz
nüsxələrin üçün: `PITWALL_WHISPER_CLI`, `PITWALL_WHISPER_MODEL`, `PITWALL_FFMPEG`.

### Quraşdırmaq

```sh
npm --prefix web ci && npm --prefix web run build      # əvvəlcə: lövhə binara yerləşir
cargo install --path crates/pitwall-cli                # pitwall (və köhnə adı orch)
cd ~/kod/layihəm
pitwall init                                           # tapşırıq qovluqları və agentlərin qaydaları
pitwall serve --local
```

Build olunmuş lövhə binarın içindədir, quraşdırılmış `pitwall` onu istənilən qovluqdan açır.
İşlədiyi yerdə `web/dist` varsa (və ya `--web-dir` verilibsə), diskdəki fayllar üstündür: `npm run
build`-dən sonra pitwall-u yenidən build etmək lazım deyil. `pitwall init` `obsidian/Tapşırıqlar`,
`obsidian/Jurnal` və agentlər üçün qısa qaydalar qeydi yaradır, olan faylı üstündən yazmır.

## Komanda rejimi

Eyni binar komanda serveri kimi işləyir. Lövhə, tapşırıqlar, qeydlər və girişlər serverdədir, amma
server özü heç vaxt terminal açmır. Hər terminal onu açan adamın kompüterində, **`pitwall-runner`**
ilə işləyir. Runner serverə özü qoşulur: açıq port və VPN lazım deyil.

```
 brauzer (hər üzv) ──https──▶ pitwall serve (/data)  ◀──wss── pitwall-runner (hər üzvün kompüteri)
                              lövhə · tapşırıqlar · qeydlər · giriş     claude · codex · agy · shell
```

**Server** (Dockerfile repodadır; biz Coolify-da işlədirik, bax [docs/coolify.md](docs/coolify.md)):

```sh
PITWALL_ROOT=alice PITWALL_ROOT_TOKEN=<ən azı 32 təsadüfi simvol> \
  pitwall serve --public-url https://pitwall.example.com --data /data
```

**Hər üzv** root-dan və ya admindən token alır (Üzvlər paneli), sonra öz kompüterində:

```sh
curl -fL -o ~/.local/bin/pitwall-runner \
  https://github.com/Kadimoff/pitwall/releases/latest/download/pitwall-runner-linux-x86_64
chmod +x ~/.local/bin/pitwall-runner

mkdir -p ~/.config/pitwall && install -m 600 /dev/null ~/.config/pitwall/runner.toml
read -rsp 'Pitwall token: ' token && echo      # ekranda və tarixçədə görünmür
printf 'server = "%s"\ntoken = "%s"\n' https://pitwall.example.com "$token" > ~/.config/pitwall/runner.toml
unset token

pitwall-runner connect claude --apply     # hər agent CLI-ı üçün bir dəfə
pitwall-runner                            # bu işlədikcə terminalların da işləyir
pitwall-runner update                     # sonra: son release, SHA256SUMS ilə yoxlanır
```

Windows üçün də build var (`pitwall-runner-windows-x86_64.exe`). `runner.toml`, systemd user
servisi və Windows Task Scheduler qaydası [docs/coolify.md](docs/coolify.md) §9-dadır.

| Rol | Nə edə bilər |
|---|---|
| `root` | hər şey; bütün workspace-ləri görür; agent terminallarına yazır (Main onundur); işi qəbul edir |
| `admin` | root-un müvəqqəti verdiyi rol: bütün workspace-ləri görür, üzv əlavə edir, workspace-ləri birləşdirir, işi qəbul edir |
| `member` | öz workspace-lərini görür, öz terminallarına yazır |

Komanda nə alır:
- **Ortaq workspace.** Root tabı menyusundan üzvlərlə bölüşür. Orada hamı hamının kartlarını öz
  rəngində görür, başqasının kartı kilidlidir. Lövhə canlıdır: hər dəyişiklik başqalarına WebSocket
  ilə dərhal çatır, kimsə kartı sürükləyəndə o hamının ekranında elə sürüklənərkən hərəkət edir. İki
  nəfər eyni anda saxlayanda biri digərinin işini silmir.
- **Agentlər tel ilə danışır.** Kartlar tel ilə bağlıdırsa, agent başqa adamın agentinə yaza bilər.
  Bunun limiti var, kart mesaj qəbul etməməyi də seçə bilər. Bütün səhifələr bağlı olanda da
  agentlər işləyir, hesabat verir, sual soruşur. Gecə danışılanlar səhər Thread-də görünür.
- **Terminalı vermək.** Kartın sahibi komanda yoldaşlarına öz terminalına yazmağa icazə verə
  bilər. Başqasının terminalına hər yazı audit jurnalına düşür.
- **Köməkçi kompüterlər.** Runner-ini komanda yoldaşına aç (məsələn GPU-lu kompüter): o orada kart
  açır, kart yenə onun öz kartı sayılır.
- **Bir layihə, hər kəsin öz klonu.** Workspace öz repo-larını bilir. Hər üzv onları bir kliklə öz
  qovluğuna klonlayır, yeni kartlar orada, öz worktree-sində açılır.
- **Hərənin öz GitHub-ı.** Hər üzv GitHub hesabını lövhədən birdəfəlik kodla qoşur, öz repo-larını,
  CI və PR-ları görür, repo-nu bir kliklə kanvaya qoyub klonlayır; SSH açarı lazım deyil. Giriş onun
  kompüterindəki `gh`-da qalır, token serverə getmir.
- **Review-da son söz.** Komanda serverində agentin təsdiqi tapşırığı yalnız «yoxlanıb» kimi
  işarələyir. Done-a root və ya admin keçirir.
- Səhifə yeni versiya deploy olunanda və runner-in serverdən köhnə olanda bunu özü deyir.

Tam müqavilə (API, protokol, qaydalar): [docs/server-rejimi.md](docs/server-rejimi.md).

## Necə işləyir

```mermaid
flowchart LR
  B["Brauzerdə lövhə<br/>React · xyflow · xterm.js"] -- "HTTP · WebSocket" --> S
  subgraph S["pitwall serve"]
    P["pitwall-pty<br/>lokal terminallar"]
    M["pitwall-mcp<br/>tapşırıq, lövhə, qeyd alətləri"]
    C["pitwall-core<br/>tapşırıqlar · vault · jurnal"]
  end
  P --> A["claude · codex · agy · sh"]
  R["pitwall-runner<br/>(komanda rejimi, hər üzv)"] -- "wss /ws/runner" --> S
  R --> A
  A -- "MCP (bearer token)" --> M
  M --> C --> V[("obsidian/<br/>Markdown tapşırıqlar + qeydlər")]
  M -. "lövhə alətləri: spawn, message, read" .-> B
```

- **Rust backend** (axum, tokio): server tərəfində vt100 ekranlı PTY sessiyaları, MCP server
  (streamable HTTP), atomik yazılan tapşırıq store-u və jurnal, komanda girişləri və runner-lər.
- **React frontend** (@xyflow/react, xterm.js): kanva, kartlar, tellər, panellər və komanda çubuğu.
- **Lövhə alətlərini** açıq səhifə yerinə yetirir: agentin `spawn_agent` çağırışı lövhədə onun
  yanında, ona bağlı kart olur. Səhifə bağlıdırsa, `board_status`, `read_terminal` və
  `send_message`-ə server özü cavab verir.

| Yol | Nədir |
|---|---|
| [`crates/pitwall-core`](crates/pitwall-core) | tapşırıq modeli, status keçidləri, Markdown vault store |
| [`crates/pitwall-pty`](crates/pitwall-pty) | agent CLI-ları üçün terminal sessiyaları |
| [`crates/pitwall-mcp`](crates/pitwall-mcp) | MCP tapşırıq, lövhə və qeyd alətləri, tokenlər və rollar |
| [`crates/pitwall-server`](crates/pitwall-server) | `pitwall serve`: HTTP, WebSocket, komanda rejimi, loop-lar, istifadə |
| [`crates/pitwall-proto`](crates/pitwall-proto) | server ilə runner arasındakı mesajlar |
| [`crates/pitwall-runner`](crates/pitwall-runner) | üzvün kompüterindəki terminallar (Linux, Windows) |
| [`crates/pitwall-cli`](crates/pitwall-cli) | `pitwall` əmri |
| [`web/`](web) | lövhə: React, Vite |
| `obsidian/` | Obsidian vault: plan, proses, tapşırıqlar (`Tapşırıqlar/`), jurnal (`Jurnal/`). Başlanğıc: [`obsidian/Başla.md`](obsidian/Ba%C5%9Fla.md) |
| `AGENTS.md`, `CLAUDE.md` | agentlər üçün təlimat |

## Tapşırıq lövhəsi

Tapşırıq belə bir fayldır, məsələn `obsidian/Tapşırıqlar/T-012.md`:

```markdown
---
id: T-012
title: "Auth API üçün token yenilənməsi"
status: todo          # todo → in_progress → review → done  (və ya cancelled)
role: backend         # planner | reviewer | frontend | backend
owner: codex
claimed_by:
files: ["crates/api/src/auth.rs", "crates/api/tests/auth.rs"]   # yazmağa icazəli yeganə yollar
depends_on: [T-010]
---
## Tapşırıq
Auth API-yə token yenilənməsi əlavə et.
## Meyar
- [ ] vaxtı keçmiş token bir dəfə yenilənir, sonra rədd edilir
- [ ] cargo test keçir
## Kontekst
## Nəticə              <!-- finish_task yazır -->
## Review
```

| Alət | Nə edir |
|---|---|
| `list_tasks`, `get_task` | lövhədə nə var |
| `create_task` | planner işi bölür |
| `claim_task` | götürə biləcəyin növbəti tapşırığı götür (bir tapşırığa bir agent) |
| `finish_task` | nəticəni yaz, ödənən meyarları işarələ, review-a göndər |
| `review_task` | qəbul et və ya rədd et, öz işini heç vaxt |
| `cancel_task` | planner todo tapşırığı səbəb yazıb ləğv edir |

Agentlər [`AGENTS.md`](AGENTS.md)-dəki protokola əməl edir, ona görə «növbəti tapşırığını götür»
və ya «review-ları yoxla» demək kifayətdir.

## Təhlükəsizlik

**Lokal rejim** (`pitwall serve --local`)
- Yalnız `127.0.0.1`-də dinləyir. `/api` və terminal soketi yalnız lövhənin öz səhifəsini qəbul
  edir, ona görə brauzerdə açıq başqa sayt terminallarına yaza bilmir.
- Hər MCP çağırışı bearer token tələb edir. Agentin adını və rollarını token müəyyən edir.

**Komanda rejimi**
- Üzvlər tokenlə girir. Server tokenin yalnız SHA-256 hash-ını saxlayır, giriş cookie-si
  `HttpOnly`, `Secure`, `SameSite=Strict`-dir. Başqa origin-dən gələn sorğu rədd edilir.
- Server heç vaxt terminal işlətmir. Runner-lər serverə TLS ilə özləri qoşulur və yalnız ümumi
  kök sertifikatlara etibar edir. Üzvün tokeni onun `runner.toml`-undadır (`600`) və agentlərə
  ötürülmür. Hər agent yalnız terminalı işlədiyi müddətdə keçərli öz sessiya tokenini alır.
- Üzv yalnız öz workspace-lərini görür və yalnız öz terminallarına yazır, sahib icazə verməyibsə.
  Root agent terminallarına yazır, kiminsə shell-inə yazmır. Başqasının terminalına hər yazı audit
  jurnalına düşür.
- Agentin mühitindəki sirlər üzvün kompüterində qalır, hər üzvün GitHub tokeni öz `gh`-ında.

**Hər iki rejim**
- Fayl ağacı, repo kartları və qeydlər sirr kimi görünən faylları (`.env`, açarlar, tokenlər)
  göstərmir.
- Səs kompüterdə qalır: yazı `pitwall serve`-ə gedir (ən çox 8 MB), müvəqqəti qovluqda
  whisper.cpp ilə oxunur və silinir.
- YOLO rejimi (agentlər icazə soruşmadan başlayır) default söndürülüdür, açılanda xəbərdarlıq
  edir. Yalnız etibar etdiyin layihələrdə işlət.

## Status

Erkən mərhələ: v0.1.5. Lokal rejim də, komanda rejimi də işləyir. Server Linux-da (və ya Docker-də),
runner-lər Linux və Windows-da işləyir. macOS-da işləyə bilər, amma yoxlanmayıb.
Pitwall hər gün özünü qurmaq üçün işlədilir: lövhə, tapşırıq alətləri, komanda rejimi və
[`web/e2e`](web/e2e)-dəki 70-ə yaxın Playwright ssenarisi Pitwall-un öz lövhəsindən tapşırıq
götürən agentlər tərəfindən yazılıb, insan review edib. [`demo/ilan`](demo/ilan) agentlərin eyni
yolla qurduğu kiçik ilan oyunudur.

**Sonrakı addımlar:** Main-in Thread-də cavab verməsi və növbəti addımları təklif etməsi · beyin
kanvada kart kimi, agentlərə tel ilə bağlı · tellər boyunca workflow (plan → build ∥ test → review) ·
yalnız Tailscale şəbəkəsindən açılan komanda serveri.

## Töhfə və yoxlama

Issue və pull request-lər xoşdur. [CONTRIBUTING.md](CONTRIBUTING.md)-dən başla.

```sh
cargo test --workspace
cargo clippy --workspace --all-targets -- -D warnings
npm --prefix web run build
npm --prefix web run e2e     # Playwright; hər ssenari öz portunda, müvəqqəti lövhə ilə
```

`npm run e2e` üçün Chromium lazımdır: `npx playwright install chromium`.

## Lisenziya

`MIT OR Apache-2.0`: [LICENSE-MIT](LICENSE-MIT) və ya [LICENSE-APACHE](LICENSE-APACHE), istədiyini
seç. Müəllif: Gadim Gadimov.
