# Pitwall

**The pit wall for your AI coding agents: watch every terminal, radio any agent.** · [English](README.md)

![Pitwall lövhəsi](docs/media/board.png)

Kodlaşdırma agentlərini (Claude Code, Antigravity `agy`, Codex …) bir lövhədə birləşdirən open source sistem. Agentlər real terminallarda işləyir, işi bir-birinə ortaq tapşırıq lövhəsi (MCP) ilə ötürür. Tapşırıqlar Obsidian vault-da Markdown faylı kimi saxlanılır.

> **Status:** erkən mərhələ, yalnız lokal rejim (`--local`). Plan və qərarlar: [`obsidian/Başla.md`](obsidian/Başla.md).
>
> **Texniki sənəd və istifadə təlimatı:** [`docs/texniki-sənəd.md`](docs/texniki-s%C9%99n%C9%99d.md): quraşdırma, lövhə, əmrlər, qısayollar, tapşırıq protokolu, arxitektura, HTTP API, MCP alətləri, təhlükəsizlik.

## Quruluş
| Yol | Nədir |
|---|---|
| `crates/pitwall-core` | tapşırıq modeli, status keçidləri, vault store |
| `crates/pitwall-pty` | agent CLI-ları üçün terminal sessiyaları |
| `crates/pitwall-mcp` | agentlər üçün MCP tapşırıq alətləri |
| `crates/pitwall-server` | `pitwall serve`: HTTP və WebSocket |
| `crates/pitwall-cli` | `pitwall` əmri |
| `web/` | lövhə interfeysi: React, Vite |
| `obsidian/` | Obsidian vault: plan, proses, tapşırıqlar (`Tapşırıqlar/`, `Jurnal/`) |
| `AGENTS.md`, `CLAUDE.md` | agentlər üçün təlimat |

## Build
Tələblər: Rust 1.89+, Node.js 20.19+ və ya 22.12+, npm.

```sh
cargo build                          # Rust workspace
cargo run -p pitwall-cli -- --version   # pitwall 0.1.0

npm --prefix web install
npm --prefix web run build           # tip yoxlaması + web/dist
npm --prefix web run dev             # http://127.0.0.1:5173
```

## İşə salmaq
```sh
npm --prefix web run build                  # lövhə: web/dist
cargo run -p pitwall-cli -- serve --local      # http://127.0.0.1:7777
```
- `pitwall serve`-i adi terminaldan işə salın, Claude Code-un içindən yox.
- Server yalnız `127.0.0.1`-də dinləyir. Lövhə `web/dist`-i, tapşırıqları `obsidian/Tapşırıqlar`-dan, jurnalı `obsidian/Jurnal`-dan götürür. Lövhənin vəziyyəti `.pitwall/board.canvas`-da saxlanılır.
- Bütün flag-lar: `pitwall serve --help`.
- İnterfeys Azərbaycanca və ingiliscədir. Brauzerin dili Azərbaycancadırsa Azərbaycanca, yoxdursa ingiliscə açılır. Ayarlarda (sağ yuxarıdakı dişli) istədiyini seçmək olar.

## Quraşdırmaq
```sh
npm --prefix web run build                  # əvvəlcə: lövhə binara yerləşir
cargo install --path crates/pitwall-cli     # pitwall (və köhnə adı orch)
cd ~/kod/layihəm
pitwall init                                # tapşırıq qovluqları və agentlərin qaydaları
pitwall serve --local
```
- Build olunmuş lövhə binarın içindədir. Quraşdırılmış `pitwall` onu istənilən qovluqdan açır.
- İşlədiyi qovluqda `web/dist` varsa (və ya `--web-dir` verilibsə), diskdəki fayllar üstündür. Ona görə `npm run build`-dən sonra pitwall-u yenidən build etmək lazım deyil.
- `pitwall init` `obsidian/Tapşırıqlar`, `obsidian/Jurnal` və agentlər üçün qısa qaydalar qeydi yaradır. Olan faylı üstündən yazmır.

**Lövhə**
- Soldakı paneldən agent seçin (Shell, Claude Code, Antigravity, Codex, Orkestrator) və lövhəyə klikləyin. Sürətli yol: sətirdəki **+**.
- Kartın yanındakı nöqtədən orkestratora xətt çəkin. Aşağıdakı sətirdən əmr bağlı agentlərin hamısına gedir, `@ad` isə yalnız birinə.
- Heç nə seçmədən aşağıdakı sətirə tapşırıq yazın: «Main» agenti açılır, işi bölür və alt-agentlər açır. Main əvvəlcə Claude Code-dur. Sətrin solundakı «Main» düyməsi onu Antigravity, Codex və ya quraşdırılmış başqa CLI ilə əvəz edir.
- Sağdakı ✓ düyməsi canlı tapşırıqlar panelini açır.
- Səhifəni yeniləyəndə terminallar, kartlar, xətlər və qruplar yerində qalır.

## Səslə yazmaq
Əmr sətrindəki mikrofon brauzerin öz səs tanımasını işlədir (Chrome, Edge, Safari). Firefox və LibreWolf-da bu yoxdur. Orada səsi `pitwall serve` özü [whisper.cpp](https://github.com/ggml-org/whisper.cpp) ilə mətnə çevirir. Hər şey bu maşında qalır, kənara heç nə getmir:

```sh
scripts/install-whisper.sh          # whisper-cli-ı build edir, small modelini yükləyir (~470 MB)
scripts/install-whisper.sh medium   # Azərbaycanca daha dəqiq, ~1.5 GB və daha yavaş
```

- Lazımdır: `git`, `cmake`, C++ kompilyatoru, `curl`, `ffmpeg`. Qovluq: `~/.local/share/pitwall/whisper`.
- Sonra `pitwall serve`-i yenidən başladın. Danışın, dayanın: sözlər sahəyə düşür (small modeli 4 nüvədə ~10 s).
- Mühərriki Ayarlar → «Səs tanıma» seçir. Öz nüsxələriniz üçün: `PITWALL_WHISPER_CLI`, `PITWALL_WHISPER_MODEL`, `PITWALL_FFMPEG`.

## Agentləri tapşırıqlara qoşmaq
Agentlər tapşırıqları `tasks` MCP serverinin alətləri ilə götürür, bitirir və yoxlayır. `pitwall serve` işləyərkən hər agenti bir dəfə qoşun:

```sh
pitwall connect claude --apply     # Claude Code
pitwall connect agy --apply        # Antigravity CLI
pitwall connect codex --apply      # Codex
export PITWALL_TOKEN="$(pitwall token codex)"   # codex-i işə salan shell-də
```

- `--apply` olmadan `pitwall connect` yalnız əmri göstərir. Göstərilən əmrdə token yoxdur.
- Tokenlər `~/.config/pitwall/agents.yaml`-dadır (`600`). Onları repoya və vault-a yazmayın.
- Qaydalar: [`AGENTS.md`](AGENTS.md) və [`obsidian/Proses/Agent protokolu.md`](obsidian/Proses/Agent%20protokolu.md).

## Yoxlamaq
```sh
cargo test --workspace
cargo clippy --workspace --all-targets -- -D warnings
npm --prefix web run e2e        # Playwright; hər ssenari öz portunda, müvəqqəti lövhə ilə
```
`npm run e2e` üçün Chromium lazımdır: `npx playwright install chromium`.

## Lisenziya
`MIT OR Apache-2.0`: [LICENSE-MIT](LICENSE-MIT) və ya [LICENSE-APACHE](LICENSE-APACHE), istədiyini seç. Müəllif: Gadim Gadimov.
