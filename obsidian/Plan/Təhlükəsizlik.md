---
tags: [plan]
updated: 2026-12-14
---
# Təhlükəsizlik

Web üzərindən terminala giriş vermək praktikada həmin maşında kod icrası deməkdir. Ona görə bu qaydalar ilk gündən dizaynın hissəsidir.

## Lokal rejim (indi)
- `orch serve --local` yalnız `127.0.0.1` ünvanında dinləyir.
- `--dangerously-skip-permissions` və oxşar flag-lər default olaraq istifadə olunmur. Lazım olarsa, agentin rolunda açıq yazılmalıdır.
- Terminal yalnız icazə siyahısındakı əmrləri işə salır. URL-dən gələn istənilən əmri icra etmir.
- Agent yalnız tapşırığın `files` siyahısındakı yerlərə yazır.
- Sirlər (API açarı, token, parol) vault-a, tapşırığa və koda yazılmır.

## Server rejimi (Mərhələ 7)
- **Şəbəkə:** server internetə birbaşa açılmır, Tailscale arxasında qalır.
- **Giriş:** passkey və ya OIDC.
- **Agent kimliyi:** hər sessiyanın öz tokeni var. MCP icazələrini server bu tokenə görə yoxlayır.
- **Sandbox:** runner agentləri bubblewrap və ya Docker içində işlədir. Hər tapşırıq ayrıca worktree-də görülür.
- **Konsol:** eyni anda yalnız bir nəfər yaza bilər, qalanları izləyir. Kimin yazdığı görünür.
- **Audit:** hər əməliyyat loga yazılır: kim, hansı agent, nə etdi.
- **Sirlər:** server konfiqurasiyasında saxlanılır, vault-da yox.

## Hesablar
Claude, ChatGPT/Codex və Google abunəlikləri adətən şəxsi istifadə üçündür. Komandada belə işləyirik:
- interaktiv işi hər üzv öz runner-ində, öz hesabı ilə görür;
- serverdə avtomatik iş üçün API açarı və ya team plan istifadə olunur.
