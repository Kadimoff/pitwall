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

### D-014 — Server rejimi: lövhə Coolify-da, terminallar üzvün öz kompüterində
- 2026-12-19 · qəbul (insan)
- Server komandanın Coolify serverində işləyir və GitHub-un `main` branch-ından avtomatik deploy olunur. Məlumat `/data` volume-undadır.
- Hər üzv öz kompüterində `pitwall-runner` işlədir (Linux, Windows). Runner serverə özü qoşulur (WSS). Terminallar və agentlər həmin kompüterdə, üzvün öz hesabı ilə işləyir. D-010-u reallaşdırır.
- Server restart olanda terminallar ölmür: runner yenidən qoşulur və onları geri bağlayır.
- Müqavilə: `docs/server-rejimi.md`, protokol: `crates/pitwall-proto`.

### D-015 — Rollar: k4 root və Main, müvəqqəti admin, hər üzvə öz workspace-i
- 2026-12-19 · qəbul (insan)
- k4 həmişə root və Main-dir. Root admin səlahiyyətini kiməsə müddətli verə bilər.
- Üzv qoşulanda onun adına workspace (qrup) yaranır. Root iki üzvün workspace-ini ortaq işləmək üçün birləşdirə bilər.
- Agent panelini hamı görür, terminalın içini isə yalnız sahibi (insanın seçimi: «hər kəs yalnız özününkünü»). İstisnalar: ortaq workspace-dəki yoldaş görə bilər, yaza bilməz. Root hamısını görür və agent terminallarına yaza bilər, çünki Main odur.
- Eyni repo-da parallel iş qarışmasın deyə agent kartları öz git worktree-sində açılır (`pitwall/<üzv>/<kart>`).
- Tapşırıqlar bütöv hissələrə bölünür, xırda parçalara yox: keyfiyyət parçalanmadan düşməsin.

### D-016 — İlk versiyada giriş hər üzvə tokenlə
- 2026-12-19 · qəbul (insan)
- Root tokeni Coolify secret-dir (`PITWALL_ROOT_TOKEN`). Üzv tokenlərini root və ya admin yaradır, serverdə yalnız SHA-256 hash-ı saxlanılır. Passkey/OIDC sonraya qalır.

### D-017 — Komanda serveri: board.nervis.study, Coolify-ı claude API ilə qurur
- 2026-12-19 · qəbul (insan)
- Pitwall serveri komandanın Coolify serverində `https://board.nervis.study` ünvanında işləyəcək. DNS-dəki A-qeydini (DNS only) claude komandanın Cloudflare API köməkçisi ilə əlavə etdi (2026-12-19).
- Coolify-da tətbiqi claude Coolify API tokeni ilə qurur. Token `~/.config/pitwall/coolify-token` faylındadır (600) və söhbətə yazılmır. Root tokenini (`PITWALL_ROOT_TOKEN`) claude yaradır və birbaşa Coolify-a yazır. Env-lər yalnız runtime-dadır, build-ə düşmür. Lokal nüsxə `~/.config/pitwall/root-token`-dadır (600).
- Server rejimi işi bitənə qədər claude işçilərinin tapşırıqlarını claude texniki yoxlayıb insanın adından qəbul edə bilər. Hər qəbulun qeydində yoxlamanın nəticəsi yazılır.

### D-018 — Kitty faylları Pitwall-ın lisenziyası ilə repoya düşür
- 2026-12-19 · qəbul (insan)
- Kitty maskotunun lövhədəki faylları (`web/src/vendor/kitty2d.js`, `web/src/assets/kitty/`, `PixelKitty`, `Kitty.tsx`) `MIT OR Apache-2.0` ilə commit olunur. Q-012-nin lisenziya hissəsi bununla bağlandı, ad sualı açıq qalır.
- Server rejimi hazır olanda claude işi commit edib `main`-ə push edir, çünki Coolify kodu GitHub-dan qurur. Aidiyyətsiz fayllar (`snake.html`, `landing-3d/` və s.) commit olunmur.

### D-019 — Ortaq workspace: hər kəs öz node-u ilə, rənglə, agentlər tel ilə yazışır
- 2026-12-19 · qəbul (insan)
- Komanda eyni workspace-də paralel işləyir. Hər node-un sahibi var (`owner`). Üzv yalnız öz node-larını dəyişir, sürüşdürür və bağlayır. Root və admin hamısını dəyişə bilir. Öz node-undan başqasının node-una tel çəkmək olar.
- Hər üzvün rəngi avtomatikdir: əlavə olunma sırasına görə 8 fərqli rəngdən biri. Rəng dəyişmir və hamıda eyni görünür.
- Ortaq tabda tel ilə bağlı agentlər bir-birinə `send_message` ilə yaza bilər, amma yalnız agent terminalına, heç vaxt shell-ə. Mesajın kimdən gəldiyi görünür. Bu, D-015-dəki «yoldaş görə bilər, yaza bilməz» qaydasının agentlər üçün istisnasıdır. İnsanın seçimi riski bilərək edilib: başqasının agentinin yazdığı mətn sənin kompüterindəki agentə əmr kimi gedir.
- İki nəfər eyni anda saxlayanda səhifə konflikt soruşmur, öz dəyişikliyini serverin lövhəsinin üstünə köçürür (T-162).
- İşi claude bu sessiyada ardıcıl edir: T-160…T-163 (T-158 və T-159-un işi də bunların içindədir, claude-un frontend rolu olmadığı üçün tapşırıqlar backend roluyla yaradıldı). Hər tapşırıqdan sonra yoxlayıb `main`-ə push edir (D-018).

### D-020 — Gecə işi: icazələr, köməkçi kompüterlər, ortaq layihə və qeydlər, agent seçimi
- 2026-12-19 · qəbul (insan, 03:50: «crone jobe ilə səhərə qədər inkişaf etdir, dayanmadan … mən yatıram»)
- claude cron ilə (hər 20 dəq) səhərə qədər (09:30) dayanmadan işləyir. İnsana sual vermir, standart seçimlərlə gedir. Hər tapşırığı yoxlayıb `main`-ə push edir (D-018) və deploy-un sağlam olduğunu yoxlayır.
- **Agent seçimi:** soldakı agent loqolarının və kartdakı agent nişanının üstünə gələndə menyu açılır. Orada bütün agentlər və bütün seçimlər olur: neçə ədəd, hansı kompüter, qovluq, YOLO, worktree, ad. Bir klikdə yalnız bir variant vermir.
- **Terminal icazəsi:** terminalın sahibi öz terminalına yazmaq icazəsini seçdiyi üzvlərə verir və geri ala bilir. Bu, sahibin öz qərarıdır, shell üçün də keçərlidir (UI xəbərdarlıq edir). İcazə kartın `orch.grants` sahəsində saxlanılır, onu yalnız sahib dəyişə bilər (D-019).
- **Köməkçi kompüterlər:** üzvün bir neçə runner-i ola bilər (məsələn GPU-lu kompüter). Kart açılanda kompüter seçilir. Runner sahibi runner-i komandaya «köməkçi» kimi aça bilər: onda başqaları da orada terminal açır. Tailscale ilə runner sadəcə server ünvanına qoşulur, əlavə iş tələb etmir. Bu, sənəddə yazılır.
- **Ortaq layihə:** workspace-in layihəsi var (git repo). Hər üzv öz kompüterində qovluğunu bir dəfə seçir (və ya runner klonlayır). Kartlar həmin qovluqda, öz worktree-lərində açılır.
- **Ortaq qeydlər (Obsidian):** agentlər komanda vault-una MCP ilə qeyd yazır və oxuyur (`Qeydlər/<workspace>/`). Lövhədə qeydlər paneli var. Agentlər bir-birinin nə etdiyini oradan başa düşür.
- Tapşırıqlar backend roluyla, owner claude, `depends_on`-suz yaradılır (claude öz işini qəbul edə bilmir, review insanındır).

### D-021 — Komanda işinin maneələri: ləğv, review, köhnə runner, mesaj növbəsi, limit, eyni fayl, audit, bir tabda bir neçə repo
- 2026-12-19 · qəbul (insan, 12:40: «githubu sonra həll edərik, backup hələlik lazım deyil, digərlərini başla, plan yazıb»)
- claude-un təklif etdiyi on maneədən səkkizi edilir. `main`-ə birləşdirmə və PR (8), avtomatik backup (9) və üzvlərin GitHub girişi sonraya qalır.
- **Ləğv:** tapşırığın yeni statusu var: `cancelled` («ləğv edildi»). İnsan onu səhifədən səbəb yazaraq ləğv edir, server rejimində yalnız root və admin. Planner agent yalnız todo tapşırığı `cancel_task` ilə ləğv edə bilir. Ləğv edilmiş tapşırıq heç kimə verilmir, `depends_on`-da bitmiş sayılır. T-158 və T-159 bununla bağlanır.
- **Review:** server rejimində agentin təsdiqi son söz deyil. agy, codex və ya başqa üzvün claude-u tapşırığı yoxlayıb təsdiqləyəndə tapşırıq review-da qalır və «agent yoxladı» kimi işarələnir. Done etmək root-un və adminin işidir. Agentin rəddi isə əvvəlki kimi tapşırığı todo-ya qaytarır. Səhifədə bir neçə tapşırığı seçib birdən qəbul etmək olur. Lokal rejimdə heç nə dəyişmir.
- **Köhnə runner:** üzvün öz runner-i serverdən köhnədirsə (versiyası kiçikdir və ya `clone`, `changes` imkanı yoxdur), səhifə yuxarıda banner göstərir: hansı kompüter, hansı versiya, necə yeniləmək. Sonra `pitwall-runner update` əmri gəlir: son release-i endirir, SHA256SUMS ilə yoxlayır, binarı dəyişir.
- **Mesaj növbəsi:** agentin mesajı terminala insan yazarkən düşmür. İnsan həmin terminala son saniyələrdə yazıbsa, ya da yazdığını Enter ilə bitirməyibsə, mesaj növbədə gözləyir və insan dayananda yazılır. Göndərən agent mesajın növbədə olduğunu bilir.
- **Limit:** başqa üzvün agentinə gedən mesajların həddi var: bir üzvün agentlərindən bir karta saatda 30 mesaj. Kartın sahibi kartda «Mesaj qəbul etmirəm» seçə bilər. Onda başqa üzvlərin agentləri ona yaza bilmir, root-unkular da. Sahibin öz agentləri yazmağa davam edir. Root terminala özü yaza bilir.
- **Eyni fayl:** kartın «Dəyişikliklər» paneli və `card_changes` eyni tabdakı başqa kartların da dəyişdiyi faylları göstərir: «Ömər · frontend də dəyişir».
- **Audit:** başqasının terminalına edilən hər yazı serverdə gündəlik jurnala yazılır: root-un yazısı, icazəli üzvün yazısı, agent mesajı, icazə dəyişikliyi, terminalı bağlamaq. Jurnalda kim, kimin terminalı, nə vaxt və neçə bayt olduğu qalır. Klaviatura mətni yazılmır, çünki orada sirr ola bilər. Agent mesajının mətni isə yazılır, çünki o, onsuz da Thread-də görünür. Jurnalı root və admin görür.
- **Bir tabda bir neçə repo:** tabın əsas layihəsindən başqa əlavə repo-ları da ola bilər, hər birinin öz klonu və hər üzvün öz qovluğu var. Kart açılanda repo seçilir. Beləcə Nervis və nervis-api agentləri bir tabda olur və tellə danışır. Tablar arası tel edilmir.
- Ardıcıllıq: ləğv → review → köhnə runner banneri → mesaj növbəsi → limit → eyni fayl → audit → bir neçə repo → `pitwall-runner update`. Hər tapşırıq D-020 kimi yoxlanır və `main`-ə push edilir (D-018). Runner-i dəyişən tapşırıqlar 0.1.3 release-ini tələb edir, tag insanın icazəsi ilə qoyulur.
- Tapşırıqlar backend roluyla və owner claude ilə yaradılır.

### D-022 — GitHub root-undur: GitHub terminalı, sonra GitHub paneli
- 2026-12-19 · qəbul (insan, 16:25: «github məndə olduğu üçün … bağlantı sadəcə root-a aid, istəsəm başqasına da icazə verə bilərəm … terminal ayırıb ona icazə verə bilərəm … github qovluğu görünsün … istədiyim reponu əlavə edə biləcəm github api ilə. hələlik terminalı et»)
- GitHub-a çıxış root-undur. Push və deploy (Coolify `main`-dən qurur) root-un GitHub girişi ilə olur.
- **GitHub terminalı (indi):** root başladıcıda «GitHub» seçib kart açır. Kart həmişə root-un öz kompüterində açılır və orada olan GitHub girişi ilə işləyir (SSH açarları və ya `gh` girişi). Server `github` ilə kartı yalnız root-dan və yalnız root-un öz runner-ində açır. Kartda GitHub nişanı olur, yenidən başlayanda da GitHub kartı qalır.
- **Başqasına vermək:** root kartın icazə menyusundan (D-020, `grants`) üzvə həmin terminala yazmağa icazə verir. Üzv root-un terminalına yazır, açar və token onun kompüterinə getmir. İcazəni root istədiyi vaxt geri alır. Hər yazı audit jurnalına düşür (D-021).
- **GitHub paneli (sonra):** «GitHub qovluğu» qeyd kimi lövhədə görünür: root-un repo-ları, istənilən repo GitHub API ilə əlavə olunur. Bunun üçün root-un GitHub tokeni lazımdır. Harada saxlanacağı panel tapşırığında qərarlaşdırılır, vault-a və koda yazılmır.
- Tapşırıqlar: T-192 GitHub terminalı (backend, owner claude), T-193 GitHub paneli (todo, insan başlamağı deyəndə).

### D-023 — GitHub paneli: token root-un `gh` girişindədir
- 2026-12-19 · qəbul (insan, 16:58: «github panelini də başla, token gh ilə olsun»)
- GitHub tokeni root-un kompüterindəki `gh` girişində qalır (`gh auth login`). Server, səhifə və vault onu heç vaxt görmür. Runner `gh api` ilə yalnız oxuyur. Serverə tokeni yox, cavabın lazım olan sahələrini qaytarır.
- Server runner-dən yalnız sabit sualları soruşur: «mənim repo-larım» və «bu repo» (son commit-lər, açıq PR-lar, son CI işləri). Sərbəst `gh` əmri yoxdur, yazan (POST/DELETE) sorğu yoxdur.
- Panel yalnız root-undur (sağ alət paneli → GitHub). İzlənən repo-ların siyahısı serverdə lövhənin yanındakı `github.json`-da saxlanır. Repo `owner/name` kimi əlavə edilir və GitHub API ilə yoxlanır. Repo düyməylə workspace-ə bağlanır: tabın layihəsi boşdursa layihə olur, deyilsə əlavə repo olur (T-190).
- Runner `gh` tapanda serverə `github` imkanını bildirir. Bu, runner-in yeni release-ini (0.1.4) tələb edir. Tag insanın icazəsi ilə qoyulur.
- T-193 fayl siyahısı dar olduğu üçün (proto və server testləri yox idi) ləğv edilir, iş T-195 ilə görülür.

### D-024 — Repo kartı: kanvada canlı qovluq, Main-ə xəttlə bağlanır
- 2026-12-19 · qəbul (insan, 19:00: «indi burada misal üçün nervisi və nervis-api-ni yükləyə bilərik, canlı qovluq kanvada olsun, main-dən ora sadəcə keçid olsun»; seçimlər: «Repo kartı + fayl ağacı», «Main agent-dən kartlara xətt»)
- **Repo kartı:** workspace-in hər repo-su (layihə və əlavə repo-lar, T-190) üçün kanvaya kart qoyula bilər.
  - Kartın başlığında repo-nun adı, branch-i və GitHub linki olur.
  - Altında baxan adamın öz klonunun git vəziyyəti görünür: branch, `origin`-dən nə qədər önə və ya geri olduğu, commit edilməmiş fayllar və son commit-lər.
  - Ən altda qovluğun fayl ağacı olur. Fayla klikləyəndə kod kartı açılır.
  - Kart açıq olduqca məlumatı özü yeniləyir.
  - Hər üzv kartda öz qovluğunu öz runner-i vasitəsilə görür. Qovluğu yoxdursa, kart onu layihə panelində klonlamağı təklif edir.
- **GitHub hissəsi:** CI və açıq PR-lar kartda yalnız root-a görünür, çünki onlar root-un `gh` girişindən gəlir (D-023). Üzvlər yalnız öz klonlarının git məlumatını görür.
- **Main-ə xətt:** agent kartından (Main və ya başqa agent) və ya orkestratordan repo kartına xətt çəkilir.
  - Bağlı agent `board_status`-da repo-nu görür: adını, branch-ini və kartın sahibinin kompüterindəki qovluğunu.
  - Main `spawn_agent`-də `repo` verəndə işçi həmin repo-nun qovluğunda açılır. Main-ə bir repo bağlıdırsa, `repo` verilməsə də işçi orada açılır.
- **Təhlükəsizlik:** server fayl və git suallarını yalnız baxan adamın lövhədə yazılmış öz qovluğu üçün soruşur, adam istədiyi yolu verə bilmir. Sirr kimi görünən fayllar əvvəlki kimi göstərilmir.
- **GitHub panelindən:** root üçün repo-nun yanında «Kanvaya qoy» düyməsi olur. O, repo-nu workspace-ə bağlayır (D-023) və onun kartını kanvaya qoyur.
- **Runner:** git vəziyyəti üçün runner-in yeni sualı lazımdır (`repo` imkanı, runner 0.1.5). Köhnə runner-də kart fayl ağacını göstərir, git hissəsində isə «runner-i yenilə» yazır. Tag insanın icazəsi ilə qoyulur.
- Tapşırıqlar: T-196 backend (proto, runner, server, MCP), T-197 frontend (kart, xətlər, `board_status`, `spawn_agent`, GitHub paneli). Owner claude, D-018 kimi yoxlanır və `main`-ə push edilir.

### D-025 — GitHub hər üzvə açıqdır: hərə öz hesabı ilə
- 2026-12-27 · qəbul (insan: «github loginini aktivləşdir, bağlanan hər kəs repo icazəsini asanca verə bilsin, repo-nu kanvaya əlavə etməkdəki problemi də düzəlt, platformada GitHub-a bağlanmağı sərbəst et»)
- D-022 və D-023-dəki «yalnız root» qaydasını əvəz edir. GitHub paneli və GitHub terminalı hər üzvündür, yalnız öz kompüterində və öz girişi ilə. Root başqasının GitHub-ını soruşa bilmir.
- **Giriş:** paneldə «GitHub-a qoşul». Üzvün runner-i `gh auth login` işlədir, panel birdəfəlik kodu göstərir. Token üzvün `gh`-ında qalır, server onu görmür (D-023-ün bu hissəsi dəyişmir). Ayrıca OAuth App qurulmur.
- **Klon:** runner github.com repo-larını `gh` girişi ilə klonlayır. Səbəb: `git@github.com:` ünvanı SSH açarı istəyirdi; k4-ün kompüterində həmin açar yalnız `Kadimoff/ssc`-nin deploy key-idir.
- «Kanvaya qoy» repo-nu bağlayır, kartını qoyur və klonlayır.
- Runner 0.1.6 lazımdır. Tag insanın icazəsi ilə qoyulur.
- Tapşırıq: T-209.

### D-026 — Söhbət kartı və nitq balonları: agentlər qısa danışır, terminal arxada qalır
- 2027-01-01 · qəbul (insan: «terminal görünüşünü bəyənmirəm, agentlərin danışmasını qısa mesajlarla görsəm əla olar»; seçim: «A: Söhbət kartı + balonlar»)
- **Yeni board aləti `say {text}`:** agent nə etdiyini bir sətirlə deyir (ən çox 120 simvol), məsələn «App.tsx oxuyuram», «testlər keçdi». Cavab gözləmir. Bütün rollar görür. Səhifə bağlı olanda itirilir, növbəyə düşmür: bu, canlı xəbərdir.
- **Nitq balonu:** `say`, `send_message`, `reply`, `spawn_agent` və `ask_human` kartın başının üstündə bir sətirlik balon kimi görünür və bir neçə saniyədən sonra sönür. Agentdən agentə gedən mesaj xətt boyunca o birinə axır.
- **Söhbət kartı:** agent kartının əsas üzü söhbətdir: avatar, ad, vəziyyət və son qısa mesajlar. Terminal bir kliklə açılır, seçim kartda qalır. Shell kartı terminal kimi qalır. Agent cavab gözləyəndə söhbət üzündə «Cavab ver» çıxır və terminalı açır.
- **Thread:** yeni «Danışıq» filtri yalnız agentlərin bir-birinə yazdıqlarını və `say` sətirlərini göstərir.
- Main-in təlimatı və `board_status` agentlərə hər addımda `say` işlətməyi deyir.
- Tapşırıqlar: T-213 backend (`say` aləti), T-214 frontend (balon, söhbət kartı, filtr).

### D-027 — Terminallar tmux-da yaşayır; «Cron» və «Prompt» panelləri
- 2027-01-02 · qəbul (insan: «tmux alətini də gətir, cron job qurma və generate professional prompt bölməsi də olsun»; seçim: «Terminallar ölməsin»)
- **tmux:** lokal terminallar Pitwall-un öz tmux serverində açılır, Pitwall yenidən başlayanda eyni id ilə qayıdır. `PITWALL_TMUX=1` ilə yanır, tmux 3.8+ istəyir; yoxdursa, əvvəlki davranış qalır.
- **Cron:** vaxtı gələndə Main-ə tapşırıq yazır və ya shell əmri işlədir. Yalnız lokal rejimdə.
- **Prompt:** qısa fikirdən peşəkar prompt düzəldir, Main-ə düz mətn kimi verir.
- Tapşırıqlar: T-218, T-219, T-220.
