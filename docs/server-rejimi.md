# Server rejimi: müqavilə

Bu sənəd server rejimini quran tapşırıqların (T-142 … T-148) ortaq müqaviləsidir. Burada API-lər, protokol və qaydalar yazılıb. Tapşırıq burada yazılandan fərqli bir şey edirsə, fərqi tapşırığın «Nəticə» bölməsinə yaz. Qərarlar: D-014, D-015, D-016 (`obsidian/Plan/Qərarlar.md`).

## 1. Şəkil

```
 brauzer (hər üzv) ──https──▶  pitwall serve (Coolify, /data)  ◀──wss /ws/runner── pitwall-runner (üzvün kompüteri)
                               lövhə, tapşırıqlar, giriş,                          PTY-lər: claude, codex, shell …
                               terminal tarixçəsi                                  │
                               /mcp  ◀──────────── https, Bearer <sessiya tokeni> ──┘ (agentlər)
```

- Server heç vaxt öz kompüterində terminal açmır. Hər terminal onu açan üzvün runner-ində işləyir.
- Runner serverə özü qoşulur (çıxan WSS bağlantısı). Üzvün kompüterində açıq port, Tailscale və ya NAT ayarı lazım deyil.
- Lokal rejim (`pitwall serve --local`) olduğu kimi qalır. Server rejimi eyni binardır (D-006).

## 2. İnsanlar və rollar

| Rol | Kim | Nə edə bilər |
|---|---|---|
| `root` | Biri, env-dən: `PITWALL_ROOT` (default `k4`) | Hər şey. Bütün workspace-ləri və terminalları görür. Hamının agent terminalına yaza bilər, çünki Main odur. Admin verir və geri alır, üzv silir. |
| `admin` | Root-un müvəqqəti verdiyi üzv (`admin_until`) | Bütün workspace-ləri görür, üzv əlavə edir, workspace-ləri birləşdirir. Başqasının terminalına yaza bilməz. |
| `member` | Hər kəs | Yalnız öz workspace-lərini və oradakı terminalları görür. Yalnız öz terminallarına yazır. |

- Üzvün adı slug-dır, `[a-z][a-z0-9-]{0,31}` (`besir`, `omer`). Görünən adı (`display`) sərbəstdir: «Bəşir».
- **Token.** `pitwall_m_` + 32 təsadüfi baytın hex-i. `team.json` yalnız SHA-256 hash-ını saxlayır. Token yaradılanda bir dəfə göstərilir.
- **Root-un tokeni** `PITWALL_ROOT_TOKEN` env-indədir (Coolify secret, ən azı 32 simvol). `team.json`-da saxlanmır.
- **Müvəqqəti admin.** `admin_until` (ms) keçəndən sonra üzv yenidən `member` sayılır. Bunun üçün cron lazım deyil, yoxlama hər sorğuda olur.
- **Tapşırıqlarda son söz (D-021).** Tapşırığı qəbul etmək, rədd etmək və ləğv etmək root-un və adminlərindir. Agentin `review_task approve`-u tapşırığı done etmir, «yoxladı» kimi işarələyir (`reviewed_by`). Planner agent yalnız todo tapşırığı `cancel_task` ilə ləğv edə bilir.

## 3. `pitwall serve` server rejimində

```
pitwall serve --public-url https://pitwall.example.com --data /data [--listen 0.0.0.0:7777]
```

| Env / flag | Nədir |
|---|---|
| `--public-url` | Məcburidir (`--local` yoxdursa). İcazəli `Origin` budur. Agentlərə verilən MCP ünvanı `<public-url>/mcp` olur. |
| `--data` | Hər şeyin yaşadığı qovluq (Coolify volume). |
| `--listen` | Default `0.0.0.0:7777`. TLS-i Coolify (Traefik) bağlayır. |
| `PITWALL_ROOT`, `PITWALL_ROOT_TOKEN` | Root. Token yoxdursa və ya qısadırsa, server başlamır. |

`/data` belə qurulur:

```
/data/team.json          üzvlər (hash-lar), rollar, admin_until, hər üzvün layihə qovluqları
/data/board.canvas       lövhə (bütün workspace-lər)
/data/vault/obsidian/    tapşırıqlar, jurnal, plan; yoxdursa ilk başlanğıcda `pitwall init /data/vault` edilir
```

`team.json` belə görünür:

```json
{ "members": [ { "name": "besir", "display": "Bəşir", "role": "member", "admin_until": null,
                 "token_sha256": "…", "projects": ["/home/besir/code/app"], "open": "/home/besir/code/app" } ] }
```

Yazılış atomikdir (müvəqqəti fayl, sonra `rename`), faylın icazəsi `600`-dür.

## 4. Giriş (HTTP)

- `POST /api/login {token}` → `200 {name, display, role}` qaytarır və bu cookie-ni qoyur: `pitwall=<token>; HttpOnly; Secure; SameSite=Strict; Path=/; Max-Age=2592000`. Səhv token → `401`.
- `POST /api/logout` cookie-ni silir.
- `GET /api/me` → `{mode: "server", name, display, role, admin_until}`. Girişsiz → `401`. Lokal rejimdə həmişə `{mode: "local", name: "local", display: "", role: "root"}` qaytarır, ona görə web iki rejimdə eyni kodla işləyir.
- Server rejimində `/api/login` və `/api/me`-dən başqa bütün `/api/*`, həmçinin `/ws/term`, cookie tələb edir. Cookie yoxdursa → `401`. `Origin` başlığı varsa, `public-url`-in origin-i ilə eyni olmalıdır, əks halda → `403`.
- Statik səhifə (`/`, assetlər) girişsiz verilir: giriş ekranını web özü göstərir.

### Üzvlər

| Sorğu | Kim | Cavab |
|---|---|---|
| `GET /api/members` | hamı | `[{name, display, role, admin_until, online, runners: [{id, host, os, agents, helper_for}]}]`. Token və hash cavaba düşmür. `helper_for`: runner-də kimin terminal aça bildiyi (§6a). |
| `PUT /api/runners/{owner}/{host}/helper {for}` | runner-in sahibi, root | `for: ["besir"]`, `["*"]` (bütün komanda) və ya `[]` (bağla). `204`. Başqasının runner-i → `403`. |
| `POST /api/members {name, display}` | root, admin | `201 {name, token}`. Token yalnız bu cavabda görünür. Üzvün öz workspace-i də yaradılır (§5). |
| `POST /api/members/{name}/token` | root | Yeni token, köhnəsi dərhal işləməz olur. `{name, token}` |
| `POST /api/members/{name}/admin {minutes}` | root | `minutes: null` adminliyi geri alır. Root-un öz rolu dəyişmir. |
| `DELETE /api/members/{name}` | root | Üzv silinir, runner-i ayrılır, terminalları dayanır. |
| `GET /api/audit?day=YYYY-MM-DD` | root, admin | O günün (UTC, verilməsə bu gün) audit qeydləri, ən yenisi əvvəldə (ən çox 1000), və faylı olan günlər: `{day, entries, days}`. Üzv → `403`, gün düzgün deyilsə → `400` (§6). |

## 5. Lövhə: hər üzvün öz workspace-i

- `orch.tabs[]`-ın hər elementinə `members: string[]` sahəsi əlavə olunur. `members` olmayan köhnə tab yalnız root-a görünür.
- Üzvün heç bir tabı yoxdursa, server ilk `GET /api/board`-da onun üçün tab yaradır: `{id: "ws-<name>", name: <display>, members: [<name>]}`. «Bəşir qoşuldu, Bəşir qrupu yarandı» bu deməkdir.
- **`GET /api/board`** üzvə yalnız onun görünüşünü verir. Görünüşə bunlar daxildir:
  - `me ∈ members` olan tablar (root və admin üçün bütün tablar);
  - `tab`-ı bu tablardan biri olan node-lar;
  - iki ucu görünən edge-lər.
  
  `ETag` bu görünüşün hash-ıdır.
- **`PUT /api/board`** (`If-Match`: görünüşün versiyası) üzvün görünüşünü əvəz edir. Görünməyən tablara və onların node-larına toxunulmur.
  - Üzvün yeni yaratdığı tabda `members` `[me]` olur.
  - Mövcud tabın `members`-ini yalnız root və admin dəyişə bilər. Başqasından gələn dəyişiklik sakitcə nəzərə alınmır.
  - `412` qaydası əvvəlki kimidir (§5.22), amma yalnız görünüş üzrə işləyir: Bəşirin saxlaması Öməri narahat etmir.
- **Canlı yenilənmə (T-157).** Səhifə hər 2 saniyədə `GET /api/board`-u `If-None-Match: <öz versiyası>` ilə soruşur. Görünüşdə dəyişiklik yoxdursa, server boş `304` qaytarır. Dəyişiklik varsa, `200` və yeni görünüş gəlir, səhifə də onu F5-siz götürür. Səhifədə göndərilməmiş dəyişiklik, gedən saxlama və ya açıq konflikt varsa, səhifə gözləyir. Gizli tab soruşmur, görünən olanda dərhal soruşur.
- **Canlı lövhə (T-208).** 2 saniyədə bir soruşmaq dəyişikliyi başqasına 1–3 saniyəyə çatdırırdı, sürüklənən kart isə yalnız buraxılandan sonra gedirdi. İndi səhifə `GET /ws/board` WebSocket-ini açır (`crates/pitwall-server/src/live.rs`, `web/src/live.ts`).
  - Giriş və `Origin` qaydası `/api/*` ilə eynidir: cookie yoxdursa `401`, başqa origin `403`. Lokal rejimdə yoxdur (`404`): bir brauzerin tabları bir-birini `BroadcastChannel` ilə eşidir.
  - Açılanda server `{"t":"hello","version"}` göndərir. Səhifənin versiyası fərqlidirsə, səhifə lövhəni bir dəfə soruşur.
  - Server lövhəni hər saxlayanda (`PUT /api/board`, yeni üzvün workspace-i) hər açıq sokete onun adamının **öz görünüşü** gedir: `{"t":"board","version","board"}`. Bu, `GET /api/board`-un verdiyi görünüş və versiyadır, yalnız görünüş dəyişəndə göndərilir. Görmədiyin tab və node gəlmir. Kamera (`viewport`) versiyaya daxil deyil. Səhifə öz saxlamasının versiyasını tanıyır və onu götürmür. Göndərilməmiş dəyişikliyi varsa, onu əvvəl özü göndərir (412 → T-162).
  - **Sürükləmə.** Kart sürüklənərkən səhifə saniyədə ~25 dəfə `{"t":"move","tab","nodes":[{id,x,y}]}` göndərir, buraxanda da son yeri. Server bunu yalnız göndərənin hərəkət etdirə biləcəyi kartlar üçün ötürür: özününkü, sahibsiz köhnə kart, root və admin üçün istənilən kart. Kart həmin tabda olmalıdır, tabı da göndərən görməlidir. 20 ms-dən sıx gələn mesaj atılır. Mesaj tabı görən başqa soketlərə `{"t":"move","by","tab","nodes"}` kimi gedir, göndərənin öz soketinə qayıtmır.
  - Alan səhifə kartı həmin yerdə müvəqqəti göstərir («kölgə»): lövhəyə yazmır, saxlamır, `transform` 80 ms-də sürüşür. Kölgə saxlanmış lövhə kartı o yerdə göstərəndə və ya 4 saniyə yeni yer gəlməyəndə silinir. Sürükləmə heç yerə yazılmır, yer saxlama ilə gəlir.
  - Server rejimində səhifə dəyişikliyi 150 ms-dən sonra saxlayır (lokalda 400 ms).
  - Soket yavaş qalanda (256 hadisə geri) server `{"t":"behind"}` göndərir, səhifə soruşur. 25 saniyədən bir ping gedir, çünki Cloudflare susan soketi 100 saniyədə bağlayır. Soket qopanda səhifə yenidən qoşulur: 0,5 s, sonra ikiqat artır, ən çox 10 s.
  - Ehtiyat: soket bağlıykən səhifə əvvəlki kimi 2 saniyədə bir soruşur, açıqkən isə yoxlama üçün 15 saniyədə bir.
- **Node sahibi (D-019, T-160).** Hər node-u yaradanın adı `orch.owner`-də saxlanılır. Server onu özü yazır, səhifənin göndərdiyi `owner`-ə baxmır. Terminal kartı həmişə sessiyasının sahibinindir, kim qoysa da. Ortaq tabda üzvün saxlaması başqasının node-unu dəyişmir, yerini oynatmır, silmir: server saxlanmış nüsxəni saxlayır, xəta qaytarmır. İki ucu başqasının node-unda olan teli də üzv əlavə edə və silə bilmir. Bir ucu özününkü olan teli (məsələn öz kartından Kamilin orkestrinə) çəkə və silə bilir. Root və admin hər şeyi dəyişir, node-un sahibi isə dəyişmir. `owner`-i olmayan köhnə node-lar tabın hər üzvünə açıqdır.
  - Görünüşün versiyası tabların `viewport`-unu (kameranı) nəzərə almır. Kamera hər səhifənin özünündür: kiminsə ortaq tabda sürüşməsi başqalarına xəbər deyil və onların saxlamasını `412` etmir.
  - Saxlama `412` alanda göndərilməmiş dəyişiklik yalnız kameradırsa, səhifə konflikt soruşmur. Serverin lövhəsini götürür, öz kamerasını saxlayır.
- **Qrupları birləşdirmək.** Root (və ya admin) mövcud «workspace birləşdir» əməliyyatını edir. Hədəf tabın `members`-i iki tabın birləşməsi olur. Bundan sonra Bəşir də, Ömər də ortaq tabı və oradakı hər iki üzvün terminallarını görür.

## 6. Terminallar server rejimində

- `sessions::Info`-ya bu sahələr əlavə olunur: `owner` (üzv), `runner` (`besir/laptop`), `host`, `online` (runner qoşuludurmu).
- **Görmək** (`GET /api/sessions`, `/ws/term?session=`, `/screen`) mümkündür, əgər:
  - `owner == me`, və ya
  - root və ya admin-sən, və ya
  - `owner` mənimlə eyni tabın `members`-indədir.
- **Yazmaq** (WS input, `/input`, `/signal`, `DELETE`, resize) mümkündür, əgər `owner == me`-dirsə. Root başqasının yalnız agent terminalına (`agent != shell`) yaza bilər, shell-inə yaza bilməz. Başqa halda → `403`, WS-də isə input sakitcə atılır.
- **Terminal icazəsi (D-020, T-165).** Terminalın sahibi kartdakı açar düyməsindən («İcazə ver») üzvləri seçir. Siyahı kartın `orch.grants` sahəsində saxlanılır, onu yalnız kartın sahibi dəyişə bilər (D-019 qoruması). İcazəli üzv həmin terminala yaza, ölçüsünü dəyişə, siqnal və loop göndərə bilər (`Access::Use`). Terminalı bağlamaq (`DELETE`) yalnız sahibə və root-a qalır. Shell üçün də icazə vermək olur, menyu bunun kompüterə tam giriş olduğunu xəbərdar edir. Server icazəni hər dəfə lövhədən oxuyur, ona görə geri alınan icazə dərhal təsir edir. Yalnız sessiya sahibinin kartındakı `grants` sayılır.
- **Agentdən agentə mesaj (D-019, T-160).** `send_message` başqa üzvün agentinə yazanda `/input` gövdəsində `from: <göndərən sessiya>` də gedir. Server yazmağa yalnız bu şərtlərin hamısı ödənəndə icazə verir: `from` yazanın öz agent sessiyasıdır; hədəf agentdir, shell deyil; iki kart eyni tabdadır və hər iki sahib onun `members`-indədir; kartlar tel ilə bağlıdır (eyni orkestrə və ya onun qrupuna tel, ya da lider və işçi). Başqa halda `403`. Mesajın əvvəlində göndərənin adı yazılır (`[claude 1]: …`), ona görə alan kimdən gəldiyini görür.
- **`POST /api/sessions`**-ə yeni sahələr gəlir: `runner?`, `worktree?` (bool, T-153) və `name?` (kartın adı; worktree branch-ının slug-ı ondan qurulur, yoxdursa sessiya id-sindən). `cwd` üzvün kompüterindəki mütləq yoldur, verilməyibsə onun `open` layihəsi götürülür.
  - Runner verilməyibsə: üzvün qoşulu yeganə runner-i seçilir. Bir neçədirsə, ən son qoşulan. Heç biri yoxdursa → `409 "runner qoşulu deyil: kompüterində pitwall-runner-i işə sal"`.
  - Server sessiya id-sini və sessiya tokenini yaradır, sonra runner-ə `Start` göndərir. `Started`/`Failed` cavabını 15 s gözləyir: `201 Info`, `400 <runner-in xətası>` və ya `504`.
  - Komanda serverin kataloqundan (`agents::builtin()` + `agents.custom`) qurulur. Agent runner-in `agents` siyahısında deyilsə → `400 "<agent> bu kompüterdə tapılmadı"`.
  - Sirlər (`agent.env`) serverdə olmur: runner agentə öz mühitini verir.
- `GET /api/agents` server rejimində üzvün runner-inin `agents` siyahısına görə `installed` qaytarır.
- `/ws/term?cmd=` (birbaşa spawn) server rejimində bağlıdır → `400`.
- **Runner qopanda** sessiyalar silinmir, `online: false` olur. Kart «bağlantı yoxdur» göstərir, yazmaq → `409`.
  - Runner yenidən qoşulanda `Hello.sessions` ilə eyni `sid`-lər yenidən bağlanır.
  - Server bu `sid`-i tanımırsa (yəni restart olub), `Live` yaradır və `Replay` istəyir. Lövhə köhnə `sid`-lə kartı yenidən qoşur.
  - Sessiya id-ləri restart-dan sonra da toqquşmamalıdır. İndiki `{run:x}-{n}` buna uyğundur.

### 6a. Köməkçi kompüterlər (D-020, T-166)

Məsələn, Kamilin GPU-lu kompüteri var və Bəşir modelini orada öyrətmək istəyir. Kamil o kompüterdə adi qaydada `pitwall-runner` işə salır (`--host gpu`). Sonra Üzvlər panelində runner-inin yanındakı «köməkçi et» düyməsindən Bəşiri və ya «Bütün komanda»nı seçir. Panel artıq hamıya açıqdır: üzv əlavə etmək və token vermək yenə root və adminlərə qalır, öz kompüterini açmaq isə hər kəsin öz işidir.

- `team.json`-da `helpers: {"kamil/gpu": ["besir"] | ["*"]}` saxlanılır. Runner qopsa da qeyd qalır, Kamil onu bağlayana qədər.
- Bəşir «Agent yarat» siyahısının yuxarısındakı «Kompüter» seçimində `gpu · Kamil (köməkçi)`-ni seçir. Yeni kartlar orada açılır (`POST /api/sessions {runner: "kamil/gpu"}`). Seçim brauzerdə yadda qalır; restart olunan kart isə öz kompüterində qalır.
- **Sahib açan adamdır.** Terminal Bəşirindir: onun rəngində görünür, agentin MCP adı `claude@besir`-dir, tapşırıqları Bəşirin adına götürür. Kartda «gpu · Kamil» nişanı olur.
- **Kompüterin sahibi də görür, yaza və bağlaya bilər.** Kamil öz kompüterində açılan hər terminalı görür, ona yaza və `DELETE` edə bilər (`Access::Write`), çünki o, onun kompüteridir.
- Qovluq verilməyibsə terminal köməkçi kompüterin ev qovluğunda açılır: Bəşirin öz layihə yolu orada yoxdur.
- Server restart olanda runner terminalları geri qaytarır. Kimin açdığı `team.json`-un `lent` hissəsində saxlanılır, ona görə terminal yenə Bəşirin qalır. Bitmiş terminalların qeydi növbəti açılışda silinir.
- Kamil runner-i bağlayanda (`for: []`) yeni terminal açmaq dərhal `403` olur. Açıq terminallar işləməyə davam edir, Kamil onları özü bağlaya bilər.
- Üzv silinəndə onun runner-ləri bağlanır, o da başqalarının siyahısından çıxır.

**Tailscale ilə (gələcək).** Runner serverə özü qoşulur (çıxan WebSocket), ona görə köməkçi kompüterə açıq port, statik IP və ya VPN lazım deyil: internet kifayətdir. Tailscale qurulanda iki yol var:
1. Server yenə public qalır, kompüterlər Tailscale-siz qoşulur. Heç nə dəyişmir.
2. Server yalnız tailnet-də olur: `pitwall serve --public-url https://pitwall.<tailnet>.ts.net --listen 100.x.y.z:7777` (və ya `tailscale serve`). Runner-lər `--server https://pitwall.<tailnet>.ts.net` ilə qoşulur. Bu halda lövhəni yalnız tailnet-dəki insanlar görür.

Hər iki halda giriş üzv tokeni ilə olur, Tailscale əlavə bir divar kimi işləyir. GPU kompüterində runner-i xidmət kimi işlətmək olar (`systemd --user` və ya Windows Task Scheduler): kompüter açılanda özü qoşulur.

### 6b. GitHub terminalı (D-022, T-192)

Hər üzv GitHub terminalını öz kompüterində, öz GitHub girişi ilə açır (D-025; əvvəl yalnız root açırdı). Giriş üzvün kompüterindədir: `gh` və ya SSH açarları. Server onu heç vaxt görmür.

- Başladıcıda (agent loqosunun üstündə dayan və ya sağ klik) **GitHub** qutusunu seçir və kartı açır. Agent istənilən ola bilər: shell, claude, codex …
- `POST /api/sessions {github: true}`: başqasının köməkçi kompüteri seçilibsə, cavab `403` olur, çünki adamın GitHub girişi orada yoxdur. Başladıcı GitHub seçiləndə köməkçi kompüterləri siyahıdan çıxarır.
- GitHub kartı worktree-də açılmır: push checkout-un özündən gedir.
- Sessiya `github: true` kimi işarələnir (`/api/sessions`, kartda «GitHub» nişanı). İşarə `team.json`-un `sessions` qeydində saxlanılır (`"github": true`). Server restart olanda runner terminalı geri qaytarır və işarə qalır. Runner terminalı özü GitHub kartına çevirə bilmir: işarə yalnız serverin qeydindən gəlir.
- Kartda `orch.github` saxlanılır: «yenidən başlat» kartı yenə GitHub terminalı kimi açır. Kopyalanıb yapışdırılan kart isə adi terminal olur.
- **Başqasına vermək.** Sahib kartın açar menyusundan (§6, `grants`) üzvü işarələyir. Üzv sahibin terminalına yazır, açar və token onun kompüterinə getmir. Menyu xəbərdarlıq edir: «icazə verdiyin adam sənin GitHub girişinlə push edə bilər». Hər yazı audit jurnalına düşür (D-021), icazəni sahib istədiyi vaxt geri alır.
- Lokal rejimdə (`pitwall serve --local`) kart sadəcə işarələnir.

### 6c. GitHub paneli (D-023, D-025, T-195, T-209)

Sağ alət panelindəki **GitHub** düyməsi hər üzvə görünür. Hər kəs öz GitHub hesabını, öz repo-larını və öz izlədiyi siyahını görür.

**Qoşulmaq.** Panel girişin olmadığını görəndə «GitHub-a qoşul» düyməsini göstərir:
1. üzvün öz runner-i onun kompüterində `gh auth login --web` işlədir;
2. paneldə birdəfəlik kod və `github.com/login/device` linki görünür;
3. üzv kodu GitHub-da yazıb icazə verir, repo-lar paneldə özü açılır.

Kod 15 dəqiqə keçərlidir. Kompüterdə `gh` yoxdursa, panel onu quraşdırma əmrini göstərir (Linux, macOS, Windows). Quraşdırandan sonra runner-i yenidən başlatmaq lazım deyil, «Yoxla» kifayətdir.

Panelin tərkibi:
- `@login` (kim girib);
- izlənən repo-lar: hər birində son CI işinin nişanı (yaşıl, qırmızı, sarı), açıq PR sayı, son push vaxtı;
- açılan repo-da son 3 CI işi, açıq PR-lar (müəllif, branch) və son 5 commit;
- `owner/name` ilə və ya GitHub linki yapışdırmaqla repo əlavə etmək;
- «Bütün repo-larım» siyahısı və onun filtri.

Açıq panel açılmış repo-lara 90 saniyədən bir yenidən baxır, qalanları «Yenilə» düyməsi yeniləyir.

**Token harada qalır.** Məlumat üzvün öz kompüterindəki `gh`-dan gəlir, onun öz girişi ilə. Server tokeni heç vaxt görmür: ondan yalnız birdəfəlik kod keçir. Server rejimində üzvün öz runner-i cavab verir, root da başqasının runner-ini soruşa bilmir; lokal rejimdə server `gh`-ı özü işlədir.
- Runner `gh` tapanda hello-da `github` imkanını bildirir (`FEATURE_GITHUB`, runner 0.1.4). Lövhədən girişi bacaran runner `github_login` bildirir (`FEATURE_GITHUB_LOGIN`, runner 0.1.6).
- Server yalnız sabit suallar verir: `Ask::Github {query: repos | repo {repo} | login | login_state}`. Runner yalnız `gh api --method GET` ilə sabit yolları çağırır: `user`, `user/repos`, `repos/{r}`, `repos/{r}/commits`, `repos/{r}/pulls`, `repos/{r}/actions/runs`.
- Repo adı əvvəlcə yoxlanır (`owner/name`). Cavabdan yalnız panelin göstərdiyi sahələr seçilir: e-poçt, icazələr, `clone_url` kimi sahələr kompüterdən çıxmır. Linklər yalnız `https://github.com/…` olur.
- `gh` xətası adama nə etməli olduğunu deyir: giriş yoxdur → `gh auth login`; repo tapılmadı; sorğu həddi doldu.

**API**
| | |
|---|---|
| `GET /api/github` | `{watch}`: izlənən repo-lar |
| `PUT /api/github/watch {watch}` | sıra ilə saxlayır, təkrarsız (böyük-kiçik hərf fərq etmir), ən çox 30 |
| `GET /api/github/repos[?runner=]` | `{login, name, repos, missing}`; giriş yoxdursa `signed_out: true`, `gh` yoxdursa `no_gh: true` və `os` |
| `POST /api/github/login[?runner=]` | girişi başladır və ya gedənə qoşulur: `{state, code, url}` |
| `GET /api/github/login[?runner=]` | `{state: idle \| waiting \| done \| failed, code?, url?, error?}` |
| `GET /api/github/repo?name=owner/name[&runner=]` | `{repo, commits, pulls, runs, missing}`. Panel repo əlavə etməzdən əvvəl də bununla yoxlayır |

- Hər sorğu yalnız soruşan adamın öz runner-inə gedir.
- Runner yoxdursa və ya köhnədirsə, cavab `409` olur: nə etməli olduğunu deyir (runner-i yenilə). `gh`-ın öz xətası `422`, səhv repo adı `400`-dür.
- Runner seçilməyibsə, adamın `gh`-lı runner-lərindən sonuncu qoşulan seçilir.
- İzlənənlər lövhənin yanındakı `github.json`-da saxlanır: `watch` root-un siyahısıdır, `members.<ad>` üzvlərinkidir.

**Workspace-ə bağla.** Repo-nun yanındakı zəncir düyməsi onu açıq workspace-ə `git@github.com:owner/name.git` kimi bağlayır:
- tabın layihəsi boşdursa, repo layihə olur (§9a);
- deyilsə, əlavə repo olur (T-190);
- artıq bağlıdırsa, heç nə edilmir.

Sonra hər kəs repo kartında və ya layihə panelində «Klonla» ilə öz qovluğunu yaradır.

**Klon hansı girişlə gedir (T-209).** Runner github.com repo-sunu bu ardıcıllıqla yoxlayır:
1. `gh`-da giriş varsa, `https://github.com/…` ünvanı `gh`-ın girişi ilə. SSH açarı lazım deyil. Klonun öz git ayarında `gh auth git-credential` qalır, ona görə `fetch` və `push` da işləyir. Token fayla yazılmır.
2. Lövhədəki ünvan olduğu kimi (məs. `git@github.com:…`, SSH açarı ilə).
3. Girişsiz `https` (açıq repo üçün).

Heç biri alınmasa, birinci cəhdin səbəbi göstərilir. Eyni repo-nun SSH, SSH ləqəbi (`git@github-iş:…`) və `https` ünvanı bir repo sayılır: qovluqda klon varsa, yenidən klonlanmır.

### 6d. Repo kartı (D-024)

Workspace-in hər repo-su (layihə və əlavə repo-lar, §9a, T-190) kanvada kart kimi dura bilər.

**Kim nəyi görür.** Hər adam kartda öz klonunu görür: tabda **öz** qovluğunu (`folders[me]`). Sorğuya öz runner-i cavab verir.
- Server qovluğu həmişə lövhədən götürür, səhifə yol verə bilmir. Ona görə heç kim başqasının kompüterində istədiyi yolu soruşa bilmir.
- Sirr kimi görünən fayllar əvvəlki kimi göstərilmir.

**API**
| | |
|---|---|
| `GET /api/repo/status?tab=&repo=[&runner=][&fresh=true]` | klonun git vəziyyəti: `{path, branch, head, base: {name, ahead, behind}, files, files_truncated, recent, repo, runner}`. `recent` son 5 commit-dir, `runner` oxunduğu kompüterdir |
| `GET /api/fs/list?path=&tab=&repo=[&runner=]` | həmin klonun qovluğu, «Fayllar» kimi (§6) |
| `GET /api/fs/read?path=&tab=&repo=[&runner=]` | həmin klonun faylı |

- `repo` boşdursa, tabın layihəsi nəzərdə tutulur. Deyilsə, əlavə repo-nun adıdır.
- **Bir kompüter (T-199).** Kart seçdiyin öz kompüterini (yeni kartların açıldığı kompüter) `runner` kimi göndərir. Köməkçi kompüter göndərilmir, çünki orada sənin klonun yoxdur. `runner` verilməsə, hər üç sorğu `repo` imkanı olan son runner-ini seçir. Belə olanda git və fayllar həmişə eyni kompüterdən gəlir, kart da kompüterin adını göstərir.
- **Yaddaş.** Server eyni runner və qovluq üçün git vəziyyətini 10 saniyə saxlayır (`repo::KEEP`). Bir adamın bir neçə tabdakı kartları runner-i bir dəfə soruşur. `fresh=true` («Yenilə» düyməsi) yaddaşı keçir.

**Cavablar**
- Tabı görməyən (üzv deyil) `403` alır. Root və admin hər tabı görür.
- Tabda belə repo yoxdursa və ya sənin qovluğun yoxdursa, `404` qayıdır: «layihə panelində onu klonla».
- Runner yoxdursa və ya `repo` imkanı olmayan köhnə runner-dirsə, `409` qayıdır: «pitwall-runner 0.1.5 … update».
- git-in öz xətası (məs. qovluq git repo-su deyil) `422` qaytarır.
- Lokal rejimdə `status` `404` qaytarır, `fs` isə layihə qovluğunu göstərir.

**Kartı qoymaq.** Üç yol var:
- layihə panelində (tab adının yanındakı layihə nişanı) layihənin «Kanvaya qoy» düyməsi və ya əlavə repo-nun yanındakı kart ikonu;
- GitHub panelində repo-nun yanındakı «Kanvaya qoy» düyməsi. O, repo-nu workspace-ə bağlayır (D-023), kartını qoyur və qovluğun yoxdursa, repo-nu evinin altına klonlayır (D-025).

Hər repo üçün tabda bir kart olur: yenidən qoyanda mövcud kart göstərilir. Kart lövhədə JSON Canvas `text` node kimi saxlanır (`orch.kind: "repo"`, `orch.repo`), Obsidian-da adı görünür.

**Kartda nə var:**
- başlıq: `owner/name`, branch və GitHub linki;
- git hissəsi: `origin`-dən ↑ önə və ↓ geri, commit edilməmiş fayllar (klikləyəndə kod kartı açılır), son commit-lər;
- GitHub-a qoşulmusansa, son CI işi və açıq PR sayı (`/api/github/repo`, 90 saniyədən bir);
- fayl ağacı: qovluqlar açılır, sirr kimi görünən fayllar bağlı qalır, fayla klikləyəndə kartın yanında kod kartı açılır. Kod kartı faylı həmin klondan oxuyur (`orch.repo`).

**Yük (T-199).** Kart yalnız ekranda görünəndə və səhifə açıq olanda yenilənir. İlk yenilənmə 30 saniyədən sonradır. Heç nə dəyişmirsə, aralıq hər dəfə ikiqat artır, 2 dəqiqəyə qədər. Dəyişiklik olanda yenidən 30 saniyəyə düşür. Kart ekrandan çıxıb uzun müddətdən sonra qayıdanda dərhal oxunur.

Qovluğun yoxdursa, kartda «Klonla» (evinin altına) və «Qovluğu özüm seçim» düymələri olur; klon alınmasa, səbəb kartda yazılır. Runner köhnədirsə, git hissəsində serverin «0.1.5 … update» mesajı görünür, fayl ağacı isə işləyir.

**Xətt.** Agent kartından (məs. Main) və ya orkestratordan repo kartına xətt çəkilir. Repo-dan repo-ya və ya başqa kartlardan xətt çəkilmir. Bağlı agent və onun orkestratorunun komandası repo-nu `board_status`-da görür: «Repo wired to you … «nervis»: git@github.com:Kadimoff/nervis.git, branch main, folder /home/k4/nervis».

**Runner.** `Ask::Repo {root}` (`FEATURE_REPO`, runner 0.1.5). Yalnız mütləq yolu olan mövcud qovluğa baxır. git-i yüngül oxuyur (T-199):
- `git --no-optional-locks status`: eyni klonda işləyən agentin git-i bizim `index.lock` ilə toqquşmur;
- untracked qovluq bir sətir kimi gəlir, faylları sadalanmır;
- sətir sayları və branch faylları yoxdur, ən çoxu 300 fayl qayıdır;
- upstream-dən ↑ önə və ↓ geri, son 5 commit (`recent`).

**Səliqəyə salma.** Repo kartı komandanın üzvü deyil. «Səliqəyə sal» və komanda düzülüşü onu yerindən tərpətmir, orkestratora bağlı olsa da.

**Main-ə xətt.** `spawn_agent`-in könüllü `repo` arqumenti var: agentə bağlı repo kartının adı. İşçi həmin repo-nun qovluğunda açılır (çağıranın sahibinin klonunda, `folderFor` ilə).
- `repo` verilməsə və agentə bir repo bağlıdırsa, işçi orada açılır. Heç biri bağlı deyilsə, işçi layihə qovluğunda açılır.
- Bir neçə repo bağlıdırsa, `repo` mütləqdir. Verilməsə, `spawn_agent` rədd edilir və bağlı repo-ları sadalayır (T-199).
- Bağlı olmayan repo adı rədd edilir və bağlı olanlar sadalanır.
- Sahibin o repo üçün qovluğu yoxdursa, `spawn_agent` əvvəlcə onu klonlamağı deyir.

### 6e. Önizləmə: dev server-in səhifəsi kanvada (T-200)

Terminal çıxışında dev server ünvanı görünəndə (`npm run dev`: `Local: http://localhost:5173/`), kartın başlığında `:5173` düyməsi çıxır.
- `localhost`, `127.0.0.1`, `[::1]` tanınır. `0.0.0.0` localhost-a çevrilir. Başqa host-lar (`Network: http://192.168…`) və Pitwall-un öz ünvanı atılır.
- Düyməyə klik səhifəni terminalın **öz veb kartında** göstərir (`orch.from` = terminalın id-si). Kart yoxdursa, terminalın yanında yaradılır.
- Bir neçə ünvan varsa, düymə siyahı açır. Hər ünvan həmin kartda yeni mini tab olur. Açıq olan ünvan təkrar tab yaratmır, sadəcə onun tabı seçilir. Kartda ən çoxu 8 tab olur; doludursa, seçilmiş tab əvəz olunur.
- Terminaldakı ünvanlar link kimi işləyir. localhost ünvanı eyni karta tab kimi açılır, başqa ünvan brauzerin yeni tabında.
- Agentin `open_web` alətində localhost ünvanı da çağıranın önizləmə kartına tab kimi düşür.
- Server rejimində düymə yalnız **öz** terminalında görünür, çünki `localhost` terminalın işlədiyi kompüterdir. Səhifə yalnız brauzer də həmin kompüterdə açıqdırsa görünür.

**Veb kartı terminala bağlamaq (T-202).** Veb kartın tutacaqları xətt qəbul edir. Terminaldan veb karta (və ya əksinə) xətt çəkiləndə, yaxud xətt kartın üstünə buraxılanda, kart həmin terminalın önizləmə kartı olur (`orch.from`).
- Terminalın çıxışda yazdığı son localhost ünvanı dərhal kartda açılır. Ünvan hələ yoxdursa, kart dev server-in işə düşməsini gözləyir.
- Bağlı terminal sonra yeni ünvan yazanda kartda **özü** yeni tab açılır. Açıq olan ünvan təkrar açılmır, kamera tərpənmir.
- Yalnız canlı çıxış belə sayılır. Səhifə açılanda yenidən oxunan köhnə çıxış tab açmır.
- Bir kart bir terminala bağlanır, bir terminalın da bir önizləmə kartı olur. Yeni xətt köhnəsini əvəz edir.
- Kartın başlığında terminalın adı çipdə görünür. Xətt silinəndə `from` da silinir.
- T-200-ün düymə ilə yaratdığı kart da terminala xətlə bağlı yaranır.
- Server rejimində başqasının terminalına bağlamaq rədd edilir, çünki onun localhost-u sənin brauzerində açılmır.



- Hər uzaq sessiyaya ayrıca token verilir: `pitwall_s_<32 bayt hex>`. Server bu xəritəni yaddaşda saxlayır: token → `{member, agent, sid, roles}`. Sessiya bitəndə (`Stop`) token silinir.
- Server restart olanda xəritə itir. Runner isə tokeni `Held.token`-da saxlayır və `Hello` ilə geri göndərir. Server tokeni yalnız bu runner-in üzvü adına və yalnız `pitwall_s_` formatında qəbul edir. Belə olanda agentin MCP-si restart-dan sonra da işləyir.
- Rollar `agents.yaml`-dakı default rollardır (`pitwall_mcp::default_roles(agent)`).
- Agentin tapşırıqlardakı adı `<agent>@<member>` olur: `claude@besir`. Root üçün yalnız `<agent>` qalır: `claude`. `pitwall_core::is_valid_agent_name` bir `@` və ondan sonra üzv slug-ını qəbul edir.
- **`owner` uyğunluğu.** Tapşırığın `owner: claude`-u istənilən `claude@*`-ə uyğundur. `owner: claude@besir` isə yalnız Bəşirin claude-una.
- Runner prosesə bu env-ləri verir:
  - `PITWALL_SESSION=<sid>`;
  - `PITWALL_TOKEN=<sessiya tokeni>`;
  - `PITWALL_URL=<public-url>/mcp`.
  
  Agentin MCP ayarı `pitwall-runner connect <agent> --apply` ilə bir dəfə qurulur: URL `$PITWALL_URL`-dən, token `Bearer $PITWALL_TOKEN`-dən götürülür.
- **Lövhə alətləri** (`desk`) sorğunu edən sessiyanın sahibinin açıq səhifəsinə gedir.
- **Səhifə bağlı olanda** (T-173) insan gecə brauzeri bağlayanda da agentlər işləməyə davam edir. Üç aləti server özü lövhə faylı və sessiyalar əsasında yerinə yetirir:
  - `board_status`: workspace, agentin kartı, orkestratorlar və komandaları, kartların vəziyyəti (`working` / `ready` / `ended`), kimə yaza bildiyi. Sonunda səhifənin bağlı olduğu yazılır;
  - `read_terminal`: kart agentin tabında ada görə tapılır, ekranı qaytarılır;
  - `send_message`: mesaj yalnız tellə bağlı karta gedir (ortaq orkestrator və ya lead/işçi), `[ad]: mətn` kimi yazılır və 120 ms sonra Enter basılır. İnsan orada yazırsa, mesaj növbədə gözləyir (T-186). Başqa üzvün kartına yalnız D-019 şərtləri ilə yazılır (hər ikisi agentdir, hər iki üzv workspace-dədir).

  Qaydalar səhifədəkilərlə eynidir (`web/src/team.ts`). `spawn_agent`, `stop_agent` və `open_web` lövhəni dəyişir, ona görə səhifəni gözləyir: «lövhə brauzerdə açıq deyil». Agentin kartı lövhə faylında hələ yoxdursa, eyni xəta qaytarılır. Səhifə açıq olanda hər şey əvvəlki kimi səhifədən keçir: tellərdə işıq yanır, mesaj lentə yazılır.
- **Gecə verilən sual** (T-175). Səhifə bağlı olanda `ask_human` sualı desk növbəsində qalır:
  - agent dərhal cavab alır: sual insanı gözləyir, cavab terminala `[insan]: …` kimi yazılacaq, ondan asılı olmayan işi davam etdirsin;
  - insan səhifəni açanda sual zəngin altında görünür;
  - bir üzv üçün növbədə ən çox 20 sual gözləyə bilər, artığı rədd edilir;
  - boş sual rədd edilir.
- **Başqa üzvün agentinə hədd və «Mesaj qəbul etmirəm» (D-021, T-187).** Bu qayda həm səhifəli (`/input` `from` ilə), həm səhifəsiz `send_message` üçün eynidir. Sahibin öz agentlərinə aid deyil.
  - Bir üzvün agentləri başqasının bir terminalına saatda ən çox 30 mesaj yaza bilər. 31-ci mesaj `429` alır, agentə neçə dəqiqə sonra yaza biləcəyi deyilir. Say serverin yaddaşındadır, server yenidən başlayanda sıfırlanır.
  - Kartın sahibi kartın açar menyusunda «Mesaj qəbul etmirəm» seçə bilər (`orch.quiet: true`). Bu açıq olanda başqa üzvlərin agentləri, root-unkular da daxil, həmin terminala yaza bilmir: `403`, «… takes no messages from other people's agents». Kartda hamıya «mesaj qəbul etmir» nişanı görünür.
  - `orch.quiet`-i yalnız kartın sahibi dəyişə bilər. Başqası, root da daxil, lövhəni saxlayanda server köhnə dəyəri qaytarır.
  - İnsanın əl ilə yazısı agent mesajı sayılmır: root-un səhifədən yazması limitə və «quiet»-ə tabe deyil.
- **İnsan yazarkən mesaj gözləyir (D-021, T-186).** Agentin mesajı (`send_message`, səhifədən də, səhifəsiz də) və səhifənin özünün yazdığı `[Pitwall]` qeydləri insan həmin terminala yazarkən oraya düşmür, növbədə gözləyir:
  - Server hər sessiya üçün insanın son düyməsinin vaxtını və sətrin bağlanıb-bağlanmadığını saxlayır: Enter, Ctrl+C və Ctrl+U sətri bağlayır, Backspace silir. Terminalın özünün göndərdiyi cavablar (fokus, siçan, kursor yeri, rənglər) yazı sayılmır.
  - Mesaj Enter-dən sonra 2 s sükut olanda yazılır (`PITWALL_TYPING_QUIET_MS`). Sətir Enter-siz qalıbsa, 30 s sükutdan sonra (`PITWALL_TYPING_OPEN_MS`). Menyuya bir düymə ilə cavab Enter qoymur, buna görə gözləmənin həddi var. Amma yarımçıq yazını 30 s saxlasan, mesaj onun arxasına yazılar.
  - Növbədəki mesajlar gəldikləri sıra ilə gedir. Bir terminal üçün növbədə ən çox 20 mesaj olur, artığı rədd edilir. Sessiya bağlananda növbə silinir.
  - Göndərən agent «Queued for «X»: its person is typing there; it is typed once they stop (N waiting)» cavabını alır. `/input` belə mesaja `202 {queued: N}` qaytarır, dərhal yazılanda isə `204`.
  - İnsanın öz yazısı heç vaxt gecikmir: o, yalnız qeyd olunur.
- **Main-in cavabı Thread-də** (T-210). `reply {text, suggestions?}` cavabı insanın Thread-inə yazır, ən çoxu 4 təklif düyməsi ilə. Alət `planner` rolundadır.
  - Səhifə bağlıdırsa, cavab desk növbəsində gözləyir və açılanda əsl vaxtı ilə görünür. Bir üzv üçün ən çox 100 cavab qalır, köhnələri atılır; 20 sual limitinə sayılmır.
  - Təklifə klik onu cavabı yazan karta düz mətn kimi göndərir. Təklifi agent yazıb, ona görə lövhə əmri («kill …», «spawn …», `@ad`) kimi oxunmur.
- **Gecənin mesajları Thread-də** (T-179). Səhifəsiz `send_message` mesajı desk növbəsinə `thread_note` kimi də qoyur. Qeyd göndərənin sahibinə, alan başqa üzvdürsə ona da gedir.
  - Səhifə açılanda qeydlər Thread-ə əsl vaxtı ilə yazılır: «İşçi 1 → Planner: …».
  - Qeydlər T-175-in 20 sual limitinə sayılmır. Bir üzv üçün ən çox 100 qeyd qalır, köhnələri atılır: mesajın özü onsuz da çatıb.
- **Təhvil verilən tapşırıqda dəyişikliklər** (T-178). Agent `finish_task` çağıranda server onun kartının runner-indən dəyişiklikləri soruşur (`Ask::Changes`, ən çox 8 s) və nəticənin altına qısa qeyd yazır: «Kartın dəyişiklikləri».
  - Qeyddə branch və onun main-dən irəli/geri məsafəsi, commit olunmamış fayllar (ən çox 20) və öz commit-ləri (ən çox 10) olur.
  - Qeyd başlıqsızdır, tapşırıq qeydinin bölmələrini pozmur.
  - Lokal rejimdə, kartsız agentdə, köhnə runner-də və ya cavab gecikəndə nəticə əvvəlki kimi qeydsiz yazılır. Səhifəyə sorğu getmir.
- **Audit jurnalı (D-021, T-189).** Başqasının terminalına edilən hər yazı `<data>/audit/<YYYY-MM-DD>.jsonl` faylına düşür (UTC günü, hər sətir bir JSON, fayl `600`):
  - Nə yazılır:
    - səhifədən yazı və ölçü dəyişməsi (`keys`);
    - `/input` (`input`);
    - agentin mesajı, səhifədən də, səhifəsiz də (`message`);
    - siqnal (`signal`);
    - terminalı bağlamaq (`close`);
    - kartın icazələrinin (`grants`) və «Mesaj qəbul etmirəm»-in (`quiet`) dəyişməsi.
  - Terminalın sahibinin öz terminalındakı işi yazılmır. `grants` və `quiet` isə sahibin öz qərarı olduğu üçün yazılır.
  - Hər qeyddə bunlar olur: `at_ms`, edən (`who`), terminal, kartın adı, terminalın sahibi (`owner`), növ (`kind`), bayt sayı.
  - Klaviatura mətni heç vaxt yazılmır, yalnız bayt sayı. Agent mesajının mətni (`text`, ən çox 4000 simvol) yazılır, çünki o, onsuz da Thread-də görünür. `agent` mesajı göndərən kartdır.
  - Səhifə hər düyməni ayrıca göndərir. Ona görə bir adamın bir terminala yazısı dəqiqəlik pəncərədə bir qeydə yığılır (`bytes`, `resizes`). Yığılan qeyd `/api/audit`-də `open: true` ilə görünür. Fayla pəncərə bitəndə, ən gec 15 s sonra düşür, server dayananda da yazılır.
  - 30 gündən köhnə fayllar həmin gün ilk qeyd yazılanda silinir.
  - Üzvlər panelində root və adminlər «Audit» bölməsini açır. Gün seçilir, qeydlər «k4 yazdı · 42 bayt → «Ömər claude» (Ömər)» kimi görünür, agent mesajının altında mətni olur.
  - Yerli rejimdə jurnal yoxdur (`/api/audit` → `404`).

## 7. Runner protokolu (`/ws/runner`)

Tiplər və frame formatı `crates/pitwall-proto`-dadır, bu bölmə yalnız axını təsvir edir.

1. Runner `wss://<host>/ws/runner`-ə qoşulur. Başlıqlar: `Authorization: Bearer <üzv tokeni>`, `Origin` yoxdur (`Origin` olan sorğu → `403`).
2. İlk text frame `Hello`-dur. `proto != VERSION` olarsa, server `Refused {reason}` göndərib bağlantını bağlayır.
3. Server `Welcome {member, runner}` göndərir. Runner id-si `member/host`-dur. Eyni id ilə yeni bağlantı gələrsə, köhnəsi bağlanır.
4. Server → runner: `Start`, `Resize`, `Signal`, `Stop`, `Replay`, `Ask`. Binar frame terminal input-udur.
5. Runner → server: `Started`, `Failed`, `Exit`, `Answer`. Binar frame terminal output-udur.
6. Ping hər 20 s-dən bir gedir. 60 s cavab gəlməsə, bağlantı ölü sayılır.
7. Runner qopanda 1, 2, 4 … 30 s fasilə ilə yenidən qoşulur, terminalları və tarixçəni (`HISTORY_BYTES`) saxlayır.
8. Server tokeni qəbul etmirsə (`401`), runner dayanır. İstisna: əvvəl qəbul olunmuş token sonradan rədd edilirsə, deməli yenilənib (T-170). Onda terminallar 30 dəqiqə işləməyə davam edir, runner yeni tokeni gözləyir:
   - insan tokeni runner-in pəncərəsinə yapışdırıb Enter basa bilər;
   - və ya tokeni `runner.toml`-a yaza bilər, runner faylı 5 s-dən bir oxuyur.

   Yalnız `pitwall_m_…` formalı sətir sınanır. Yeni tokenlə qoşulan runner terminallarını eyni sid-lərlə geri verir. 30 dəqiqə ərzində token gəlməsə, terminallar dayanır və runner səbəbini yazıb çıxır.

`Ask`:
- `Dirs {path}` qovluq seçicisi üçündür. `path` boşdursa, `home` götürülür.
- `List`/`Read` Fayllar paneli üçündür. `root`-dan kənara çıxan yol → `Answer::Error`.

Server tərəfində bunlara uyğun HTTP sorğuları:
- `GET /api/fs/dirs?path=&runner=`;
- server rejimində `GET /api/fs/list` və `GET /api/fs/read`. Bunlar üzvün `open` layihəsi ilə runner-ə gedir.

Windows-da:
- `Program::Shell` `%COMSPEC%`-dir. Runner-də `--shell pwsh` seçimi də var.
- `Signal::Interrupt` `\x03` yazmaqla göndərilir. `Stop` və `Continue` → `Failed`/xəta qaytarır.
- `PATH`-da axtarış `PATHEXT`-i nəzərə alır (`claude.cmd`).

## 8. Layihə qovluğu (app-ın içində seçim)

- Server rejimində layihələr üzvə məxsusdur (`team.json`: `projects`, `open`). `/api/projects*` cari üzvün siyahısı ilə işləyir. `project_open` yolu yoxlamaq üçün runner-ə `Dirs` göndərir.
- Ev ekranındakı «Layihə aç» qovluq seçicisini açır: `GET /api/fs/dirs`. Seçicidə `.git`-i olan qovluqlar nişanla göstərilir.

## 9. Qarışmadan paralel iş (T-153)

- `Start.worktree = "pitwall/<member>/<kart-slug>"` olarsa, runner `cwd` repo-sunda `git worktree add <cwd>/.pitwall/worktrees/<kart-slug> -b <branch>` edir (branch varsa, `-b`-siz). Sessiya həmin qovluqda açılır.
- Default: agent kartları worktree-də açılır, shell isə açılmır. Kartın menyusunda «Öz worktree-si» seçimi var.
- Worktree yalnız mümkün olanda açılır (T-156). Kompüterdə git yoxdursa, `cwd` git repo deyilsə və ya repo-da hələ commit yoxdursa, runner sessiyanı birbaşa `cwd`-də açır və bunu öz loguna bir sətirlə yazır: `<sid> (<agent>) opens in <cwd> without its own worktree: <səbəb>`. Səhv branch adı (`pitwall/` ilə başlamayan və s.) əvvəlki kimi `Failed` olur.
- Tapşırıqların `files` kilidi üzvlər arasında da işləyir, çünki hamı eyni serverin tapşırıqlarını götürür.

### 9a. Workspace-in ortaq layihəsi (D-020, T-167)

Komanda bir repo üzərində işləyir, amma hər kəs öz kompüterində, öz terminalları ilə. Workspace (tab) bunu belə bilir:

- **Layihə.** `orch.tabs[].project = {repo, branch?}`. Tabın menyusunda (sağ klik) «Layihə təyin et…» bəndi var, onu tabın hər üzvü təyin edə bilər. Server ünvanı yoxlayır (`pitwall_proto::valid_repo`): `https://`, `ssh://`, `git://`, `file://`, `user@host:path` və ya mütləq yol olmalıdır; `-…` (git-in seçimi) və `transport::…` (git-in `ext::` nəqliyyatı əmr işlədir) qəbul edilmir. Layihəni yalnız `project` göndərən yadda saxlama dəyişir, `null` onu silir. Ona görə layihəni bilməyən köhnə səhifə onu silmir.
- **Hər kəsin qovluğu.** `orch.tabs[].folders = {ad: qovluq}`. Hər kəs yalnız öz sətrini dəyişə bilir: server başqasının sətrini, root-unku da daxil olmaqla, olduğu kimi saxlayır. Qovluq bir sətirdə yazılmış, ən çoxu 500 simvolluq mütləq yoldur.
- **«Klonla».** `POST /api/clone {repo, branch?, path, runner?}` üzvün öz runner-inə `Ask::Clone` göndərir. Runner (`crates/pitwall-runner/src/clone.rs`):
  - `path`-in evin altında olduğunu yoxlayır (`..` qəbul olunmur, ana qovluq `canonicalize` edilir); qovluq olmamalı və ya boş olmalıdır;
  - `git -c protocol.ext.allow=never clone [--branch b] -- <repo> <path>` işlədir; git heç nə soruşmur (`GIT_TERMINAL_PROMPT=0`, ssh `BatchMode=yes`), 10 dəqiqədən sonra dayandırılır;
  - eyni repo-nun klonu artıq oradadırsa `cloned: false` qaytarır, başqa repo-nunkudursa xəta verir.
  
  Cavab `200 {path, cloned}` olur, xəta git-in öz mesajı ilə `400`. Səhifə qovluğu üzvün `folders` sətrinə yazır.
- **Köhnə runner.** `Hello.features`-də `clone` olmayan runner (0.1.1 və əvvəlki) üçün server dərhal `409 "… köhnədir və klonlaya bilmir: pitwall-runner-i yenilə"` qaytarır. Belə runner-də kart açmaq əvvəlki kimi işləyir.
- **Runner versiyası** (T-180). Server runner-in versiyasını User-Agent-dən (`pitwall-runner/0.1.2`) götürür. Yalnız qısa dəyər saxlanılır: hərf, rəqəm, `.`, `-`, `+`, ən çox 32 simvol. `/api/members` runner siyahısında bu `version` kimi qaytarılır, Üzvlər paneli onu kompüterin yanında göstərir (`v0.1.2`). Beləcə release-dən sonra kimin yenilədiyi görünür. Versiya deməyən köhnə runner üçün `version: null` olur.
- **Yeni kartlar.** Tabda açılan agent kartı üzvün həmin qovluğunda, öz worktree-sində açılır (`pitwall/<üzv>/<kart>`, §9). Başladıcıda yazılan qovluq bundan üstündür. Köməkçi kompüterdə (§6a) üzvün qovluğu yoxdur, ona görə orada qovluq ötürülmür.
- **Tabın başlığı.** Layihəsi olan tabda «app 2/3» nişanı görünür: repo-nun adı və neçə nəfərin qovluğunun hazır olduğu. Nişana klik layihə panelini açır.
- **Digər repo-lar (D-021, T-190).** Bir workspace-də bir neçə repo ola bilər, məsələn sayt və onun API-si. Onların agentləri bir tabda olur və tellə danışır.
  - `orch.tabs[].repos = [{name, repo, branch?, folders?}]`. Əsas layihə (`project`, `folders`) əvvəlki kimi qalır, `repos`-u bilməyən köhnə səhifə onu silmir.
  - `name` tabda repo-nun adıdır: ən çox 40 hərf, rəqəm, `-`, `_` və `.`, nöqtə ilə başlamır, tabda təkdir (hərf böyüklüyü nəzərə alınmır). Tabda ən çox 10 repo olur.
  - `repo` və `branch` layihə kimi yoxlanır (`valid_repo`, `valid_branch`). Düzgün olmayan ünvan repo-nun köhnə dəyərini saxlayır, yeni repo isə qəbul edilmir.
  - Hər repo-nun öz `folders`-i var: hər kəs yalnız öz qovluğunu dəyişir, server başqalarınınkını saxlayır. Repo silinəndə onun qovluqları da silinir.
  - `repos`-u yalnız onu göndərən yadda saxlama dəyişir: `[]` və ya `null` hamısını silir.
  - Layihə panelində «Digər repo-lar» bölməsi var. Orada repo əlavə olunur (ad ünvandan təklif edilir), silinir, hər biri üçün qovluq seçilir və «Klonla» işləyir (eyni `POST /api/clone`).
  - Başladıcıda tabın repo-ları olanda «Repo» seçimi çıxır. Kart seçilən repo-nun qovluğunda, öz worktree-sində açılır və repo-nun adını `orch.repo`-da saxlayır. Ona görə yenidən başlayanda da həmin qovluqda açılır. Qovluğu olmayan repo üçün başladıcı kartı açmır və layihə panelində klonlamağı deyir.

### 9b. Workspace-in ortaq qeydləri (D-020, T-168)

Bir workspace-də işləyən agentlər bir-birinin nə etdiyini və nə qərar verdiyini qeydlərdən bilir. Qeydlər vault-dadır: `<vault>/Qeydlər/<workspace>/<başlıq>.md`. Bunlar adi Obsidian qeydləridir.

- **Yalnız əlavə.** Hər yazı qeydin sonuna `### <vaxt> · <müəllif>` başlığı və mətn kimi əlavə olunur. Heç kim, nə agent, nə insan, qeyddə olanı dəyişə və ya silə bilmir. Vaxt UTC-dədir (`2026-12-19 06:40 UTC`), səhifə onu yerli saatla göstərir. Mətndə `### ` ilə başlayan sətir yazı sayılmır (`\### ` kimi saxlanır).
- **MCP alətləri** (bütün rollar):
  - `write_note {title, text}`: başlıqlı qeydə agentin adı və vaxtla yazı əlavə edir; qeyd yoxdursa yaradır;
  - `read_notes {query?, limit?}`: ən yeni yazılar əvvəldə gəlir, `query` başlıqda, mətndə və müəllifdə axtarır;
  - `list_notes`: qeydlər və hər birində neçə yazı olduğu;
  - `read_note {title}` (T-205): bir qeydi bütöv oxuyur. Bütün yazılarla yanaşı onun keçid verdiyi qeydləri, ona keçid verən qeydləri və adını çəkdiyi tapşırıqları da qaytarır;
  - `link_notes {from, to, why?}` (T-205): `from` qeydinə «→ [[to]] — why» yazısı əlavə edir. Hər iki qeyd artıq yazılmış olmalıdır, belə ki səhv yazılmış başlıq boş qeyd yaratmır.

  MCP təlimatında (`instructions`) qayda var: «işə başlamazdan əvvəl `read_notes` (bir qeyd üçün `read_note`), bitirəndə `write_note`, bir-birinə aid olanı `[[Başlıq]]` və ya `link_notes` ilə bağla».
- **Agentin workspace-i** onun kartının tabıdır. Server rejimində server bunu lövhə faylından terminal sessiyasına görə özü tapır, səhifənin açıq olması lazım deyil. Yerli rejimdə soruşduğu səhifədir. Kartı olmayan agentə səbəbi deyilir. `pitwall mcp` (stdio, lövhəsiz) `umumi` qovluğuna yazır.
- **Lövhədə.** Sağ alət panelində «Qeydlər» düyməsi aktiv workspace-in qeydlərini açır:
  - lent 3 saniyədən bir yenilənir;
  - axtarış və qeyd başlığına görə süzgəc var;
  - insan yazısını formadan əlavə edir (Ctrl+Enter), müəllif kimi onun adı yazılır.

  API: `GET /api/notes?workspace=&query=` və `POST /api/notes {workspace, title, text}`. Workspace-in üzvü olmayan `403` alır. Root və adminlər hamısını görür.
- **Beyin (T-205).** Qeydlər paneli iki görünüşə malikdir: «Siyahı» və «Beyin».
  - «Beyin» qeydləri Obsidian-dakı kimi qraf şəklində göstərir. Düyünlər bunlardır: qeydlər, qeydlərin adını çəkdiyi tapşırıqlar (`T-012`), yazanlar və keçid verilib, hələ yazılmamış qeydlər. Xətlər bunlardır: `[[ ]]` keçidi, tapşırıq və müəllif.
  - Ən çox bağlantısı olan qeyd ən böyük görünür. Üstünə gələndə qonşuları işıqlanır, qalanları sönükləşir. Axtarış sözü uyğun düyünləri seçir.
  - Təkər yaxınlaşdırır, boş yeri sürükləmək qrafı tərpədir, iki klik əvvəlki görünüşə qaytarır.
  - Kliklər:
    - qeydə klik onun yazılarını açır;
    - tapşırığa və ya yazana klik onu xatırladan yazıları axtarır;
    - hələ yazılmamış qeydə klik yazı formasını həmin başlıqla açır.
  - Düzüm hər dəfə eynidir: yeni heç nə gətirməyən yenilənmə heç nəyi tərpətmir.
  - Lentdəki `[[Başlıq]]` keçidi həmin qeydi açır.
  - API: `GET /api/notes/graph?workspace=` → `{nodes: [{id, kind, label, entries, updated_ms, degree}], edges: [{from, to, kind}]}`. `kind` düyün üçün `note`, `task`, `author` və ya `missing`, xətt üçün `link`, `task` və ya `author` olur. İcazələr `/api/notes` ilə eynidir.
- **Gizlilik.** `/api/docs` (Sənədlər paneli) üzvə yalnız onun olduğu workspace-lərin `Qeydlər/<ws>` qovluqlarını göstərir. Başqasının qeydini oxumaq və yazmaq `404` qaytarır.
- **Vault zip.** `GET /api/vault.zip` vault-u Obsidian üçün zip kimi verir (paneldəki endirmə düyməsi). Ora yalnız bunlar düşür: `.md`, `.canvas`, şəkillər, PDF və `.obsidian/*.json`. Digər gizli fayllar, linklər və başqa fayllar düşmür. Üzvün görmədiyi workspace-lərin qeydləri də çıxarılır. Hədd: 5000 fayl / 64 MiB, artığına `413` qaytarılır.

### 9c. Kartın dəyişiklikləri (D-020, T-171)

Hər agent kartı öz worktree-sində, öz branch-ında işləyir. Kartın nə etdiyini görmək üçün onun agent nişanına gəl və ya bas, sonra «Dəyişikliklər» seç. Panel kartın ekranının üstündə açılır, açıq qaldıqca 5 saniyədən bir yenilənir, `Esc` və ya × ilə bağlanır. Göstərdikləri:
- **branch** və son commit;
- **əsas branch-dan fərq:** neçə commit irəlidə (↑) və geridə (↓) olduğu. Əsas branch bu sıra ilə seçilir: branch-ın upstream-i; yoxdursa, kart worktree-sidirsə, əsas worktree-nin branch-ı (worktree ondan yaradılıb); yoxdursa `origin/HEAD`;
- **commit olunmamış fayllar** (`git status`): status (A, M, D, R, ?, !), commit üçün hazır olub-olmadığı, `HEAD`-ə görə əlavə və silinən sətirlər. Ən çox 300 fayl göstərilir;
- **commit-lər:** kartın əsas branch-dan sonrakı öz commit-ləri (ən çox 20). Əsas branch tapılmasa, son 10 commit.

Necə işləyir:
- Server `GET /api/sessions/{id}/changes` sorğusunu terminalın runner-inə `Ask::Changes {sid}` kimi ötürür. Runner `git`-i terminalın öz qovluğunda işlədir, ona görə yol yoxlaması lazım deyil.
- Kartı görən hər kəs (yalnız baxa bilən də) dəyişikliklərə baxa bilər, görməyən `404` alır.
- Runner qoşulu deyilsə və ya köhnədirsə (hello-da `changes` xüsusiyyəti yoxdursa), server `409` qaytarır və pitwall-runner-i yeniləməyi deyir. Qovluq git repo-su deyilsə, cavab `422` olur.
- Yerli rejimdə bu bölmə yoxdur (`404`): orada kartlar worktree-siz, layihə qovluğunda açılır.

**Agentlər üçün: `card_changes {name}` (T-172).** Bu MCP aləti bütün rollarda var və yalnız oxuyur. Agent öz workspace-indəki kartın dəyişikliklərini mətn kimi alır: branch, əsas branch-dan fərq, commit olunmamış fayllar (`M src/lib.rs  +5 -1`) və kartın öz commit-ləri. Kimə nə üçün lazımdır:
- planner işçinin nə etdiyini görür;
- reviewer tapşırığı yoxlayanda kartın dəyişikliklərinə baxır;
- işçi qonşusunun dəyişdirdiyi faylları görür və onlara toxunmur.

Server kartı lövhə faylında, agentin öz kartının tabında, ada görə tapır. Hərf böyüklüyü və kənar boşluqlar nəzərə alınmır, `İ` və `i` eyni hərf sayılır. Ona görə səhifənin açıq olması lazım deyil, başqa workspace-in kartı isə tapılmır. Runner köhnədirsə, agentə bunu deyir və sahibinin runner-i yeniləməli olduğunu bildirir.

**Eyni faylı dəyişən kartlar (D-021, T-188).** Kartın dəyişikliklərinə eyni tabdakı başqa agent kartlarının da dəyişdiyi fayllar əlavə olunur. Shell kartları sayılmır.
- Kartın faylları iki yerdən gəlir: commit olunmamış fayllar və kartın əsas branch-dan sonrakı commit-lərinin faylları (`branch_files`, `git diff --name-only base...HEAD`). Yollar repo-nun kökünə görə müqayisə olunur.
- İki kart eyni layihə sayılır, əgər runner-ləri `origin`-in eyni `owner/name`-ini deyirsə. Biri deyə bilmirsə (köhnə runner, remote yoxdur), yenə eyni layihə sayılır. Runner tam remote ünvanını göndərmir, yalnız `owner/name`-i, çünki ünvanda token ola bilər.
- Cavabda `overlaps: [{path, others: [{card, owner}]}]` gəlir. Panel yuxarıda xəbərdarlıq göstərir, fayl sətrində də «Ömər · Frontend» yazılır. `card_changes` mətninin sonunda «Same files as other cards in this workspace …» bölməsi olur.
- Digər kartların dəyişiklikləri 15 s keşdə saxlanır. Panel hər 5 s yenilənəndə runner-lərə yalnız açıq kartın sualı gedir, qalanları keşdən götürülür. Digər kartın runner-inə 5 s vaxt verilir, cavab verməyən kart sayılmır.
- Başqa tabın kartı sayılmır. Panelə baxan adam tabın üzvü deyilsə (root və adminlər istisna), siyahı boş olur.
- Köhnə runner `branch_files` və `repo` demir: onun yalnız commit olunmamış faylları sayılır. Yeni sahələr `pitwall-runner` 0.1.3-də gəlir.

## 10. Deploy (T-145)

- `Dockerfile` (multi-stage) əvvəl `npm --prefix web ci && npm run build` edir, sonra `cargo build --release -p pitwall-cli`. Son image: `debian:stable-slim` + `git` + binar.
- `CMD ["pitwall", "serve", "--public-url", "${PITWALL_PUBLIC_URL}", "--data", "/data"]` (env ilə).
- Coolify-da:
  - GitHub repo, branch `main`, «Auto Deploy» açıq;
  - `/data` persistent volume;
  - env: `PITWALL_PUBLIC_URL`, `PITWALL_ROOT`, `PITWALL_ROOT_TOKEN`;
  - port 7777, domen + HTTPS;
  - WebSocket Traefik-də default olaraq işləyir.
- `.github/workflows/release.yml` `v*` tag-ında `pitwall-runner`-i Linux x86_64 və Windows x86_64 üçün qurur və GitHub Release-ə qoyur.

## 11. Yoxlama

- **Rust:** hər crate öz testləri ilə (`cargo test -p <crate>`). Workspace-in hamısı (`cargo test --workspace`) yalnız tapşırığın sonunda işlədilir, çünki başqa agentlər eyni qovluqda paralel yazır.
- **Uçdan-uca:**
  1. Lokal `pitwall serve --public-url http://127.0.0.1:7777 --data <tmp>`, iki runner (`besir`, `omer`) eyni kompüterdə, `--host` fərqli.
  2. Bəşir öz terminalını görür, Öməri görmür. Root hər ikisini görür.
  3. Birləşdirmədən sonra ikisi bir-birini görür, amma yalnız özününkünə yaza bilir.
  4. Server restart olur, terminallar yerində qalır və davam edir.

## 12. İcra zamanı dəqiqləşənlər

### Server (T-149)
- **Rejim.** `Config`-ə yeni sahə əlavə olunmadı, rejim ayrıca verilir: `pitwall_server::Mode { Local, Team(Arc<Team>) }` və `serve_with(listener, config, mode, shutdown)`.
- **Env.** Flag-lər env ilə də verilir: `PITWALL_PUBLIC_URL`, `PITWALL_DATA`, `PITWALL_LISTEN`.
  - Docker-da exec-form `CMD` `${…}`-i açmır. Ona görə `CMD ["pitwall","serve","--data","/data"]` yazılır, ünvan isə env-dən gəlir.
  - `--local` ilə bu flag-lər nəzərə alınmır, server xəbərdarlıq verir.
- **Root tokeni** cookie-də gəzdiyi üçün içində boşluq, `;`, `,`, `"` və `\` ola bilməz. Server başlayanda bunu yoxlayır.
- **Agent tokenləri.** `--agents` verilməyibsə, `<data>/agents.yaml` işlədilir. Fayl yoxdursa, yaradılır.
- **Auth.**
  - Cookie-dən başqa `Authorization: Bearer <üzv tokeni>` də qəbul olunur. Runner və proqramlar bunu işlədir.
  - Sessiya tokeni (`pitwall_s_`) `/api`-yə giriş vermir.
  - Handler-də `me: Member` extractor-u işlədilir. Marşrutlar `guarded` router-ə yazılır.
- **Terminal açmaq.** `/ws/term?cmd=` server rejimində `400` qaytarır. Runner yoxdursa `POST /api/sessions` və `/api/fs/list|read` `409` qaytarır.
- **Layihələr.** `GET /api/projects` server rejimində `current: null` qaytara bilər. Yolun yalnız forması yoxlanır, qovluğun varlığını isə runner yoxlayır (`Dirs`). Bu yoxlama T-151-dədir.
- **`team.json`.**
  - Root `members`-də yoxdur, onun yeri `"root": {display?, projects, open}`-dur.
  - Faylda əl ilə yazılan `role: "admin"` + `admin_until: null` müddətsiz admin deməkdir. API ilə verilən adminlik isə həmişə müddətlidir.
- **Açıq tab.** Hər insanın öz açıq tabı var. Root-unku `orch.active`-dir, qalanlarınınkı `orch.active_of[name]`. `active_of` heç kimin görünüşündə göstərilmir.
- **Birləşdirmə.**
  - Root və ya admin bir tabı silib node-larını başqa taba köçürəndə, hədəf tab silinən tabın `members`-ini alır. Ona görə web-in `mergeTab`-ı dəyişmədən işləyir.
  - Üzv paylaşılan tabı bağlayanda tab yerində qalır. Yalnız ancaq onun özünə aid olan tab silinir.
  - Görünməyən tabın və ya node-un id-si ilə gələn yeni element atılır.
- **Hələ olmayanlar (T-151-ə):**
  - «eyni tabdadır» yoxlaması (§6);
  - token yenilənəndə və ya üzv silinəndə açıq WebSocket-lərin bağlanması.

### Runner (T-152)
- **Ayarların mənbəyi**, bu sıra ilə: flag → env (`PITWALL_RUNNER_SERVER`, `PITWALL_RUNNER_TOKEN`) → `runner.toml`.
  - Linux-da fayl `~/.config/pitwall/runner.toml`-dadır, Windows-da `%APPDATA%\pitwall\runner.toml`.
  - Unix-də faylın icazəsi `600` olmalıdır.
- **Replay.** Server `Replay` frame-ini sessiyanın tarixçəsinin əvəzinə qoyur, sonuna əlavə etmir. Səbəb: runner `Welcome`-dan sonra qaçırılmış output-u `Replay`-dən əvvəl göndərir.
- **Windows-da `Stop` və `Continue`.** Protokolda bunların xəta cavabı yoxdur. Ona görə `Hello.os == "windows"` olanda bu siqnallara server özü `400` qaytarır.
- **agy env dəyişənlərini açmır.** Ona görə `pitwall-runner connect agy` agy-ni `pitwall-runner mcp` stdio↔HTTP körpüsü ilə qoşur.
- **TLS** yalnız Mozilla root-larına etibar edir (webpki-roots), self-signed sertifikat işləməz.
- **Windows build.** `ring` C kompilyatoru istəyir. Release-də Windows binarı `windows-latest` (msvc) runner-ində qurulur.

### Uzaq terminallar (T-151)
- **`/ws/runner`.**
  - Lokal rejimdə `403` qaytarır.
  - Token etibarsızdırsa və ya üzv silinibsə, server bağlantını close code `4001` ilə bağlayır. Runner bunu görəndə yenidən qoşulmağa çalışmır.
- **Replay.** Runner yenidən qoşulanda server sessiyanın ekranını `\x1bc` (reset) ilə təmizləyir, sonra tarixçəni Replay-dən qurur. Kartın watch socket-i də `\x1bc` + tarixçə ala bilər.
- **Stop.** Sessiya hələ açılırkən gələn Stop növbəyə qoyulur və sessiya açılan kimi icra olunur.
- **API.**
  - `GET /api/agents?runner=<üzv/host>` həmin kompüterdə hansı agent CLI-larının olduğunu göstərir.
  - `GET /api/members`-də `online` və `runners[]` (`{runner, host, os}`) var.
  - Lokal rejimdə `/api/fs/dirs` `404` qaytarır.
- **Gözləmə vaxtı.** Runner-dən `Started` cavabı `PITWALL_START_WAIT_MS` qədər gözlənilir (default kodda, `Timing`).
- **Görünüş.** Üzvün görmədiyi terminal onun üçün yoxdur: `404`. Gördüyü, amma yaza bilmədiyi terminal: `403`.
- **Üzv silinəndə** terminalları dayanır, runner-ləri kəsilir, sessiya tokenləri ləğv olunur.
- **Restart və sahiblik (T-155).**
  - `team.json` `sessions: {sid: {owner, runner}}`-də hər runner terminalının kimin olduğunu və hansı runner-də işlədiyini saxlayır. Əvvəllər yalnız köməkçi terminallar `lent` adı ilə saxlanırdı, o fayl indi də oxunur.
  - Restart-dan sonra başqa runner-də qeyd olunmuş sid-i siyahısında göstərən runner rədd edilir və log yazılır. Sid-i təxmin etmək asandır, rədd edilməsə kartın input-u həmin runner-ə gedərdi.
  - Qeydi olmayan (köhnə) terminal əvvəlki kimi qəbul olunur və elə o an qeyd edilir.
  - Qeyd iki halda silinir: kart bağlananda (DELETE), və ya runner həmin terminal olmadan qayıdanda.
- **Token yenilənəndə** (`POST /api/members/{name}/token`) üzvün runner bağlantıları dərhal bağlanır, terminallar isə dayanmır. Yeni tokenlə qoşulan runner onları geri götürür (§7, 8-ci bənd).
- **Bitmiş terminalın** MCP tokeni elə bitən an ləğv olunur, kartın bağlanmasını gözləmir.
