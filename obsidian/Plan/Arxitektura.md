---
tags: [plan]
updated: 2026-12-14
---
# Arxitektura

Diaqram: [[Arxitektura.canvas]] · İlkin mind map: [[#İlkin dizayn]]

## Qatlar
| Qat | Vəzifəsi | Texnologiya |
|---|---|---|
| Brauzer | lövhə, terminallar, kanban, komanda paneli | TypeScript, React, React Flow (`@xyflow/react`), xterm.js (`@xterm/xterm`) |
| `orch serve` | HTTP və WebSocket, MCP, tapşırıqlara yeganə yazan; sonra auth | Rust: `tokio`, `axum`, `rmcp` |
| Runner | terminal sessiyaları, agent CLI-ları | Rust: `portable-pty` |
| Vault | tapşırıqlar, plan, jurnal | Markdown + YAML frontmatter, `notify` ilə izlənir |
| Git repo | kod; hər tapşırıq üçün ayrıca worktree (Mərhələ 4) | git |

**Lokal rejim:** hər şey bir prosesdə işləyir: `orch serve --local`, yalnız `127.0.0.1` ünvanında, girişsiz.
**Server rejimi:** runner ayrıca prosesdir və serverə özü qoşulur.

## Əsas axınlar

### Terminal
brauzer ⇄ WebSocket ⇄ `orch serve` ⇄ PTY ⇄ agent CLI

Terminal baytları binary frame ilə ötürülür. İdarə mesajları (resize, kill) JSON text frame ilə göndərilir.

### Tapşırıq
agent ⇄ MCP (Streamable HTTP, `Authorization: Bearer <agent tokeni>`) ⇄ `orch-core` ⇄ `obsidian/Tapşırıqlar/*.md`
- Token agent işə salınanda yaradılır və həmin sessiyanın MCP ayarına yazılır. Server tokendən agentin adını, rollarını və (server rejimində) kimə məxsus olduğunu bilir.
- Fayllara yalnız `orch serve` yazır, ona görə kilid fayllarına ehtiyac yoxdur: bütün yazılar proses daxilində növbəyə düzülür. Yazma atomikdir: əvvəl müvəqqəti fayl yazılır, sonra `rename` edilir.
- İnsan faylı Obsidian-da dəyişsə, `notify` bunu görür və serverin yaddaşındakı vəziyyəti yeniləyir.

### Agenti oyatmaq (Mərhələ 4)
1. **Terminala yazmaq:** agent konsolda boş dayanırsa, orkestrator mətni birbaşa PTY-yə yazır. Bu üsul istənilən CLI ilə işləyir.
2. **Headless:** arxa planda iş üçün `claude -p`, `agy -p --output-format json`, `codex exec --json`.

## Agent kataloqu (`agents.yaml`, Mərhələ 2–4)
```yaml
agents:
  claude:
    run:      [claude]
    headless: [claude, -p, "{prompt}", --output-format, json]
  agy:
    run:      [agy]
    headless: [agy, -p, "{prompt}", --output-format, json]
  codex:
    run:      [codex]
    headless: [codex, exec, --json, "{prompt}"]
```
MCP qoşulmasını mümkün olan yerdə yalnız həmin sessiyaya veririk, istifadəçinin qlobal ayarlarına toxunmuruq. Bu mümkün olmayan CLI üçün `orch connect <ad>` əmri qlobal `mcp add` işlədir.

## Repo quruluşu (T-001)
```
Orch/
├── Cargo.toml          Rust workspace
├── crates/
│   ├── orch-core/      tapşırıq modeli, status keçidləri, vault store
│   ├── orch-pty/       terminal sessiyaları
│   ├── orch-mcp/       MCP alətləri
│   ├── orch-server/    axum: HTTP, WebSocket
│   └── orch-cli/       `orch` binary: serve, connect, runner
├── web/                React + React Flow + xterm.js (Vite)
├── obsidian/           bu vault
├── AGENTS.md           agentlər üçün təlimat (claude, agy, codex)
└── CLAUDE.md           Claude Code üçün; AGENTS.md-ni daxil edir
```

## İlkin dizayndan nə dəyişdi
| Mind map | İndi | Səbəb |
|---|---|---|
| Python, `mcp` SDK | Rust, `rmcp` | [[Qərarlar#D-005 — Backend Rust, interfeys TypeScript]] |
| stdio, hər klient öz server prosesini açır | HTTP, bir `orch serve` | serverə köçmək, agent kimliyi |
| `.lock` (O_EXCL), 30 san. sonra silinir | yeganə yazan proses | kilidə ehtiyac qalmır |
| `TASKS_AGENT` dəyişəni | agent tokeni | dəyişəni hər kəs istədiyi kimi təyin edə bilər |
| `owner: agy` | `role` + istəyə bağlı `owner` | yeni CLI qoşmaq asanlaşır |
| agentlər bir-birini oyatmır | orkestrator oyadır | `agy -p` mövcuddur |
| `frontend/` | `web/` | — |

Bunlar dəyişmir: 6 alət, Markdown tapşırıqlar, «Tapşırıq · Meyar · Nəticə» bölmələri, fayl toqquşmasında rədd, ≤ 3000 simvolluq kontekst, smoke test.

## İlkin dizayn
![[Tasks MCP server — arxitektura (mind map).png]]
