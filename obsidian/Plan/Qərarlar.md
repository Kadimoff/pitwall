---
tags: [plan]
updated: 2026-12-14
---
# Qərarlar

Burada qəbul edilmiş qərarlar saxlanılır. Qərar dəyişəndə köhnəsi silinmir, yalnız statusu yenilənir: «əvəz olundu → D-0XX».

### D-001 — Open source
- 2026-12-14 · qəbul
- Lisenziya hələ seçilməyib, bax [[Açıq suallar]] Q-001.

### D-002 — agy Antigravity CLI-dır
- 2026-12-14 · fakt
- `~/.local/bin/agy` faylının imkanları:
  - `agy -p`: headless rejim (`--output-format text|json|stream-json`);
  - `agy mcp add`: MCP serveri qoşmaq (stdio və http);
  - `agy acp`: Agent Client Protocol.
- Təlimat kimi `AGENTS.md` və `GEMINI.md` fayllarını oxuyur.

### D-003 — Tapşırıqlar Obsidian vault-da saxlanılır
- 2026-12-14 · qəbul
- Vault `obsidian/` qovluğudur, tapşırıqlar `obsidian/Tapşırıqlar/T-XXX.md` fayllarıdır.
- Səbəb: format ortaqdır, insan onu görüb redaktə edə bilir və heç bir alətə bağlı deyil.

### D-004 — Terminal lövhəsi və workflow xətləri
- 2026-12-14 · qəbul
- Lövhə real terminallardan ibarətdir, qutular arasındakı xətlər isə n8n-dəki workflow rolunu oynayır.

### D-005 — Backend Rust, interfeys TypeScript
- 2026-12-14 · qəbul
- Səbəb: tək binary olduğu üçün serverə köçmək asandır, çoxlu PTY az yaddaş tutur, `portable-pty` və `rmcp` hazırdır.
- xterm.js və React Flow-un Rust-da əvəzi yoxdur, ona görə interfeys TypeScript + React ilə yazılır.
- Mind map-dəki Python seçimini əvəz edir.

### D-006 — Əvvəldən client-server arxitekturası
- 2026-12-14 · qəbul
- Lokal rejim `orch serve --local` ilə işləyir. Server rejimi eyni binary-dir.

### D-007 — MCP HTTP üzərindən, agent tokeni ilə, fayllara tək proses yazır
- 2026-12-14 · qəbul
- Mind map-dəki stdio, `.lock` (O_EXCL) və `TASKS_AGENT` modelini əvəz edir.

### D-008 — Tapşırıq rola verilir
- 2026-12-14 · qəbul
- `role` məcburidir, `owner` istəyə bağlıdır. Bax [[Rollar]].

### D-009 — n8n əsas götürülmür, workflow formatı JSON Canvas olur
- 2026-12-14 · qəbul
- n8n-in lisenziyası fair-code-dur və o, agent anlayışını tanımır. JSON Canvas açıq formatdır və Obsidian-da birbaşa görünür.

### D-010 — Komanda üçün hibrid runner modeli
- 2026-12-14 · hədəf (Mərhələ 7)
- Lövhə və tapşırıqlar serverdə saxlanılır. Agentlər hər üzvün öz kompüterində, öz hesabı ilə işləyir.

### D-011 — Əvvəl proses, sonra proqram
- 2026-12-14 · qəbul
- İş axını əvvəlcə əl ilə işləyir ([[Agent protokolu]]). MCP serveri sonra eyni addımları avtomatlaşdırır.

### D-012 — Layihənin açıq adı: Pitwall
- 2026-12-15 · qəbul (insan)
- Repo: `github.com/Kadimoff/pitwall`. Obraz: F1-in pit wall-u, yəni komandanın bütün maşınları canlı izlədiyi və pilotlara radio ilə əmr verdiyi yer.
- `orch` əmri, paketlər, interfeys və sənədlər Pitwall adlanacaq. Mövcud qoşulmalar qırılmasın deyə `orch` əmri, `ORCH_*` dəyişənləri və `.orch/` qovluğu keçid dövründə də işləyəcək ([[T-082]]).
- Alternativlər: Muxboard (hər yerdə boş idi), Karvan, Ordu, Meydan. Seçilməyənlər: Conductor, Fleet, Crew, Swarm, Overmind (tutulub).

### D-013 — Lisenziya: MIT və ya Apache-2.0, müəllif Gadim Gadimov
- 2026-12-15 · qəbul (insan)
- Kod iki lisenziya ilə yayılır: `MIT OR Apache-2.0`, istifadəçi birini seçir. Bu, Rust ekosistemindəki adi seçimdir: MIT sadədir, Apache-2.0 patent qorunması verir. Fayllar: `LICENSE-MIT`, `LICENSE-APACHE`. Müəllif hüququ: Gadim Gadimov. Q-001 bununla bağlandı.
- Açıq repoya bu repo-nun öz inkişaf tarixçəsi (`obsidian/Tapşırıqlar/T-*.md`, `obsidian/Jurnal/`, `obsidian/Araşdırma/`) düşmür, yalnız bu kompüterdə qalır. Vault-un skeleti (`Başla.md`, `Plan/`, `Proses/`, `Şablonlar/`) açıqdır.
