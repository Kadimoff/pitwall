# Pitwall serveri Coolify-da

Bu sənəd Pitwall serverinin Coolify-da necə qurulduğunu və üzvün kompüterində `pitwall-runner`-in necə işə salındığını addım-addım göstərir. Server GitHub-un `main` branch-ından özü deploy olunur: hər push yeni image qurur və onu işə salır.

Server rejiminin müqaviləsi (API, rollar, runner protokolu) `docs/server-rejimi.md`-dədir. Qərar: D-014.

```
 brauzer ──https──▶ Traefik (Coolify) ──▶ pitwall serve (konteyner, /data)  ◀──wss /ws/runner── pitwall-runner (üzvün kompüteri)
```

Server heç vaxt öz konteynerində terminal açmır. Terminallar üzvlərin runner-lərində işləyir. Buna görə deploy zamanı terminallar ölmür (bax §7).

## 0. Nə lazımdır

- **Coolify 4.7 serveri.** Proxy Traefik v3 olmalıdır (Coolify-ın defaultu).
- **Coolify-da GitHub App.** Sources → GitHub App. Repo (`Kadimoff/pitwall`) bu app-a açıq olmalıdır. Auto Deploy-un webhook-u bu app ilə özü qurulur.
- **Domen.** Məsələn `pitwall.example.com`. Onun DNS `A` yazısı Coolify serverinin IP-sinə yönəlməlidir.
- **Root tokeni.** Ən azı 32 simvol olmalıdır. Onu öz kompüterində yarat və parol menecerində saxla:

  ```sh
  openssl rand -hex 32
  ```

  Bu token heç vaxt repo-ya, vault-a və ya çata yazılmır. Yalnız Coolify-da secret kimi saxlanır.

## 1. Tətbiqi yarat

1. Projects → layihəni seç → **+ New** → **Private Repository (with GitHub App)**.
2. GitHub App-ı və `Kadimoff/pitwall` repo-sunu seç.
3. **Branch:** `main`.
4. **Build Pack:** `Dockerfile`.
5. **Base Directory:** `/`, **Dockerfile Location:** `/Dockerfile`.
6. **Continue** düyməsini bas. Hələ deploy etmə, əvvəlcə aşağıdakı addımları bitir.
7. Configuration → Advanced: **Auto Deploy** açıq olsun. Bundan sonra `main`-ə hər push deploy edir.

Image belə qurulur (`Dockerfile`):
1. `npm ci && npm run build` lövhəni qurur.
2. `cargo build --release -p pitwall-cli` lövhəni binarın içinə qoyur.
3. Son image `debian:trixie-slim`-dir. İçində yalnız `pitwall`, `git`, `curl` (health check üçün) və `tini` var.

npm, cargo registry və `target/` BuildKit kəşlərində saxlanılır. Buna görə yalnız bizim kod dəyişəndə Coolify bütün asılılıqları yenidən qurmur. Coolify-ın «Docker cleanup» funksiyası build kəşini silərsə, növbəti build bir dəfə uzun çəkir.

Rust build-i default olaraq 2 paralel işlə gedir (`ARG CARGO_BUILD_JOBS=2`). Belə olanda yaddaşı az olan serverdə də build yaddaş çatmadığı üçün yarımçıq dayanmır.
- Server böyükdürsə və build-i sürətləndirmək istəyirsənsə, env-lərə `CARGO_BUILD_JOBS=8` (və ya `default`, yəni hər CPU-ya bir iş) əlavə et.
- Yaddaş yenə çatmırsa, `CARGO_BUILD_JOBS=1` yaz.
- Hər iki halda onu **build** dəyişəni kimi işarələ. Bu dəyişən sirr deyil.

## 2. Domen, port, HTTPS

Bunlar Configuration → General bölməsindədir:

- **Domains:** `https://pitwall.example.com`. `https://` ilə yazanda Traefik Let's Encrypt sertifikatını özü alır.
- **Ports Exposes:** `7777`.
- **Ports Mappings:** boş qalsın.
  - Mapping portu Traefik-dən və TLS-dən yan keçərək host-da açır.
  - Coolify-da mapping olanda rolling update da işləmir.

## 3. Volume: `/data`

Configuration → Persistent Storage → **+ Add** → **Volume Mount**:

| Sahə | Dəyər |
|---|---|
| Name | `pitwall-data` |
| Destination Path | `/data` |

Serverin bütün vəziyyəti bu volume-dadır:

```
/data/team.json          üzvlər (yalnız token hash-ları), rollar, layihələr
/data/board.canvas       lövhə
/data/vault/obsidian/    tapşırıqlar, jurnal, plan (ilk başlanğıcda yaranır)
/data/agents.yaml        agentlərin tokenləri və rolları (MCP)
```

- **Konteyner root kimi işləmir.** İstifadəçi `pitwall`-dur (uid/gid `10001`). Yeni named volume sahibini image-dən götürür, ona görə əlavə iş lazım deyil.
- **Directory Mount (bind) seçsən,** host qovluğunu bir dəfə bu istifadəçiyə ver:

  ```sh
  sudo chown -R 10001:10001 /srv/pitwall-data
  ```

- **Ehtiyat nüsxə.** Coolify volume adının əvvəlinə tətbiqin id-sini əlavə edir. Adı `docker volume ls | grep pitwall-data` ilə tap, sonra:

  ```sh
  docker run --rm -v <volume>:/data:ro -v "$PWD":/backup debian:trixie-slim \
    tar czf /backup/pitwall-data-$(date +%F).tgz -C /data .
  ```

## 4. Env-lər

Configuration → Environment Variables:

| Ad | Nümunə | Nədir |
|---|---|---|
| `PITWALL_PUBLIC_URL` | `https://pitwall.example.com` | İnsanların açdığı ünvan. Domenlə hərfbəhərf eyni olmalıdır: `https`, `www`-suz/`www`-lu, sonda `/` olmadan. Server yalnız bu `Origin`-ə icazə verir. Agentlərin MCP ünvanı `<bu>/mcp` olur. |
| `PITWALL_ROOT` | `k4` | Root-un adı. Default `k4`-dür. |
| `PITWALL_ROOT_TOKEN` | `<token>` | Root-un tokeni, ən azı 32 simvol. Yoxdursa və ya qısadırsa, server başlamır. |
| `RUST_LOG` | `info` | İstəyə görə. Daha çox log üçün: `debug`. |

- **Bu dəyişənlər yalnız işləmə vaxtı üçündür.** «Build Variable» (yeni versiyalarda «Available at Buildtime») işarəsini götür. Build dəyişənləri image-in tarixçəsinə yazılır, token isə ora düşməməlidir.
- **`PITWALL_ROOT_TOKEN`-i kilidlə** (🔒 Lock). Bundan sonra Coolify onu bir daha göstərmir.
- `PITWALL_ROOT_TOKEN` cookie-də gəzir. Ona görə orada boşluq, dırnaq, vergül, nöqtəli vergül və `\` ola bilməz. `openssl rand -hex 32` buna uyğundur.
- Image-in komandası `pitwall serve --data /data`-dır. Qalanını `pitwall serve` env-dən özü oxuyur:
  - `PITWALL_PUBLIC_URL` → `--public-url`;
  - `PITWALL_LISTEN` → `--listen` (default `0.0.0.0:7777`, dəyişməyə ehtiyac yoxdur).

  `PITWALL_PUBLIC_URL` və ya `PITWALL_ROOT_TOKEN` yoxdursa, konteyner aydın xəta ilə dayanır.

## 5. Health check

`Dockerfile`-da `HEALTHCHECK` var: `curl http://127.0.0.1:7777/`. Səhifə girişsiz açılır, ona görə `200` serverin cavab verdiyini göstərir.

Coolify Dockerfile-dakı yoxlamanı tapır və onu işlədir. Health Checks bölməsində ayrıca yoxlama qurmaq lazım deyil. Yeni konteyner `healthy` olana qədər trafik köhnə konteynerə gedir.

## 6. WebSocket

Traefik v3 WebSocket bağlantılarını (`Upgrade`) əlavə ayar olmadan ötürür. Ayrıca label lazım deyil. Pitwall-un uzunömürlü bağlantıları bunlardır:

- `/ws/term`: lövhədəki terminal kartları;
- `/ws/runner`: üzvlərin runner-ləri;
- `/mcp`: agentlərin tapşırıq alətləri (HTTP + SSE axını).

Problem olarsa:

- **Bağlantılar düz 60 s-dən sonra qırılır.** Traefik v3-də `readTimeout`-un defaultu 60 s-dir. Servers → serverin → Proxy → konfiqurasiyada `command`-a bu sətri əlavə et və proxy-ni restart et:

  ```
  - '--entrypoints.https.transport.respondingTimeouts.readTimeout=0s'
  ```

  Bu restart həmin serverdəki bütün tətbiqlərə təsir edir.
- **Domen Cloudflare proxy-sinin arxasındadır** (narıncı bulud). Network → WebSockets açıq olmalıdır. Cloudflare boş bağlantını 100 s-də bağlayır. Runner hər 20 s-dən bir ping göndərdiyi üçün bu kifayətdir.
- **MCP axını gecikir və ya hissə-hissə gəlmir.** Tətbiqin Advanced bölməsində «Enable Gzip Compression»-ı söndür.

## 7. Deploy necə gedir və terminallar niyə ölmür

1. `main`-ə push edilir. GitHub App Coolify-a xəbər verir.
2. Coolify image-i qurur (kəşlərlə) və yeni konteyneri işə salır.
3. Yeni konteyner `healthy` olanda Traefik ona keçir. Köhnə konteyner `SIGINT` ilə dayanır.
   - `STOPSIGNAL SIGINT` təyin olunub, PID 1 `tini`-dir. Server bu siqnalla səliqəli bağlanır.

Terminallar serverdə deyil, runner-lərdə yaşayır (`docs/server-rejimi.md` §6, §7):

- Server dayananda runner-in bağlantısı qopur, amma PTY-lər işləməyə davam edir. Çıxış runner-in tarixçəsində qalır.
- Runner 1, 2, 4 … 30 s fasilə ilə yenidən qoşulur. `Hello`-da öz sessiyalarını və onların tokenlərini göndərir. Yeni server həmin kartları yenidən bağlayır və tarixçəni (`Replay`) istəyir.
- Agentlərin MCP-si də işləməyə davam edir, çünki sessiya tokeni runner-də saxlanılır.
- Kəsilmə bir neçə saniyə çəkir. Bu müddətdə kart «bağlantı yoxdur» göstərir və yazmaq olmur.

> Rolling update zamanı bir neçə saniyə ərzində köhnə və yeni konteyner eyni `/data`-nı görür. Yazılar atomikdir (müvəqqəti fayl, sonra `rename`), ona görə fayl korlanmır. Ən pis halda həmin saniyələrdə köhnə serverə gedən bir dəyişiklik itə bilər.

## 8. İlk giriş

1. Deploy bitəndən sonra `https://pitwall.example.com`-u aç.
2. `PITWALL_ROOT` adı və root tokeni ilə daxil ol.
3. Üzv əlavə et, məsələn `besir`. Onun tokeni **bir dəfə** göstərilir. Tokeni üzvə təhlükəsiz kanalla ver: çatda və ya tapşırıqda açıq yazma.
4. Token itərsə, root və ya admin onu yeniləyir. Köhnə token o an etibarsız olur.

## 9. Runner: üzvün kompüteri

Hər üzv öz kompüterində `pitwall-runner` işlədir. Runner serverə özü qoşulur (çıxan WSS bağlantısı), ona görə açıq port, Tailscale və ya NAT ayarı lazım deyil.

Runner ayarı bu ardıcıllıqla götürür: əvvəl flag, sonra env, sonra `runner.toml`.

| Ayar | Flag | Env | `runner.toml` açarı |
|---|---|---|---|
| Serverin ünvanı | `--server` | `PITWALL_RUNNER_SERVER` | `server` |
| Üzvün tokeni | `--token` | `PITWALL_RUNNER_TOKEN` | `token` |
| Kompüterin lövhədəki adı | `--host` | — | `host` |
| Windows-da shell | `--shell pwsh` | — | `shell` |

- **`runner.toml`-un yeri.** Linux-da `~/.config/pitwall/runner.toml` (`$XDG_CONFIG_HOME` təyin olunubsa, onun içində). Windows-da `%APPDATA%\pitwall\runner.toml`.
- **Faylın icazəsi.** Linux-da faylda token varsa, faylın icazəsi `600` olmalıdır. Başqa halda runner işə düşmür və `chmod 600` etməyi deyir.
- **`--host`.** Yalnız `a-z`, `0-9` və `-` ola bilər, ən çox 32 simvol. Default kompüterin adıdır.
- **Tokeni komanda sətrində (`--token`) yazma.** O, shell tarixçəsinə və proses siyahısına düşür.
- **Token heç yerə sızmır.** Runner tokeni loga yazmır və agentlərə ötürmür. Hər agent terminalı yalnız öz sessiya tokenini (`PITWALL_TOKEN`) alır.
- **TLS.** Runner yalnız ümumi (Mozilla) kök sertifikatlara etibar edir. Coolify-ın Let's Encrypt sertifikatı ilə işləyir. Self-signed sertifikatla və ya şirkətin öz CA-sı ilə işləmir.

Fayllar GitHub Release-dədir (§10). Ən son versiyanın ünvanı:

```
https://github.com/Kadimoff/pitwall/releases/latest/download/<fayl>
```

Hər release-də `SHA256SUMS` də var.

### Linux

```sh
mkdir -p ~/.local/bin
curl -fL -o ~/.local/bin/pitwall-runner \
  https://github.com/Kadimoff/pitwall/releases/latest/download/pitwall-runner-linux-x86_64
chmod +x ~/.local/bin/pitwall-runner
```

Binar statikdir (musl), istənilən x86_64 Linux-da işləyir.

Ayar faylını yarat. Token daxil edilərkən ekranda görünmür:

```sh
mkdir -p ~/.config/pitwall
install -m 600 /dev/null ~/.config/pitwall/runner.toml
read -rsp 'Pitwall token: ' token && echo
printf 'server = "%s"\ntoken = "%s"\n' https://pitwall.example.com "$token" > ~/.config/pitwall/runner.toml
unset token
```

İndi runner-i işə sal:

```sh
pitwall-runner
```

Runner işlədiyi müddətcə terminallar da işləyir. Runner-i bağlasan, onun açdığı terminallar da bağlanır.

Runner-in daim işləməsi üçün onu systemd user servisi kimi qur:

```sh
mkdir -p ~/.config/systemd/user
# Runner agentləri PATH-da axtarır. systemd-nin PATH-ı qısadır, ona görə öz PATH-ını faylda saxla:
echo "PATH=$PATH" > ~/.config/pitwall/runner.env

cat > ~/.config/systemd/user/pitwall-runner.service <<'UNIT'
[Unit]
Description=Pitwall runner
After=network-online.target
Wants=network-online.target

[Service]
EnvironmentFile=%h/.config/pitwall/runner.env
ExecStart=%h/.local/bin/pitwall-runner
Restart=always
RestartSec=5

[Install]
WantedBy=default.target
UNIT

systemctl --user daemon-reload
systemctl --user enable --now pitwall-runner
loginctl enable-linger "$USER"     # sistemə daxil olmamış da işləsin
journalctl --user -u pitwall-runner -f
```

### Windows

PowerShell-də (admin lazım deyil):

```powershell
$dir = "$env:LOCALAPPDATA\Programs\Pitwall"
New-Item -ItemType Directory -Force $dir | Out-Null
Invoke-WebRequest -UseBasicParsing -OutFile "$dir\pitwall-runner.exe" `
  https://github.com/Kadimoff/pitwall/releases/latest/download/pitwall-runner-windows-x86_64.exe

# PATH-a bir dəfə əlavə et (yeni açılan terminallarda görünür)
$userPath = [Environment]::GetEnvironmentVariable('Path', 'User')
if (($userPath -split ';') -notcontains $dir) {
  [Environment]::SetEnvironmentVariable('Path', "$userPath;$dir", 'User')
}
```

- Binar Visual C++ runtime-ı tələb etmir.
- Binar imzalı deyil. Faylı brauzerlə endirmisənsə, SmartScreen xəbərdarlıq edəcək. Bu halda `Unblock-File "$dir\pitwall-runner.exe"` işlət.

Ayar faylını yarat. `%APPDATA%` yalnız sənin hesabına açıqdır:

```powershell
$cfg = "$env:APPDATA\pitwall"
New-Item -ItemType Directory -Force $cfg | Out-Null
$secure = Read-Host 'Pitwall token' -AsSecureString
$token = [Net.NetworkCredential]::new('', $secure).Password
# ascii: faylın əvvəlinə BOM yazılmasın
Set-Content -Encoding ascii -Path "$cfg\runner.toml" -Value @(
  'server = "https://pitwall.example.com"',
  "token = `"$token`"",
  'shell = "pwsh"'   # cmd istəyirsənsə, bu sətri sil
)
Remove-Variable token, secure
```

Yeni PowerShell pəncərəsi aç və runner-i işə sal:

```powershell
pitwall-runner
```

Windows-a girəndə runner-in özü işə düşməsini istəyirsənsə, Task Scheduler-də tapşırıq yarat:

```powershell
$action  = New-ScheduledTaskAction -Execute "$dir\pitwall-runner.exe"
$trigger = New-ScheduledTaskTrigger -AtLogOn -User $env:USERNAME
Register-ScheduledTask -TaskName 'Pitwall runner' -Action $action -Trigger $trigger
```

Runner-in pəncərəsini bağlasan, onun terminalları da bağlanır.

Windows-da bəzi şeylər fərqlidir:
- Shell default olaraq `%COMSPEC%`-dir (cmd). `shell = "pwsh"` və ya `--shell pwsh` PowerShell 7-ni seçir.
- Ctrl-C `\x03` kimi göndərilir.
- «Dayandır/Davam et» siqnalları dəstəklənmir.
- Agentlər `PATHEXT` ilə tapılır, məsələn `claude.cmd`.

### Agentləri serverin tapşırıq alətlərinə qoş

Hər agent CLI üçün bunu hər kompüterdə bir dəfə et:

```sh
pitwall-runner connect claude --apply
pitwall-runner connect codex --apply
pitwall-runner connect opencode --apply
pitwall-runner connect agy --apply
```

Heç bir agentin konfiqinə token yazılmır. Runner hər terminala iki dəyişən verir:
- `PITWALL_URL`, yəni `<server>/mcp`;
- `PITWALL_TOKEN`, yəni həmin terminalın sessiya tokeni.

Agentlər bu dəyişənləri belə işlədir:

| Agent | Necə qoşulur |
|---|---|
| claude | HTTP: `${PITWALL_URL}` və `Authorization: Bearer ${PITWALL_TOKEN}` (user scope). |
| codex | HTTP: `--url <server>/mcp --bearer-token-env-var PITWALL_TOKEN`. Serverin ünvanı `runner.toml`-dan, env-dən və ya `connect … --server`-dən götürülür. |
| opencode | HTTP: `{env:PITWALL_URL}` və `{env:PITWALL_TOKEN}`. |
| agy | **stdio körpüsü.** agy MCP ayarında env dəyişənlərini açmır: serverə hərfi `${PITWALL_TOKEN}` gedərdi. Ona görə agy serverə birbaşa HTTP ilə qoşulmur. O, `pitwall-runner mcp`-ni işə salır. Bu körpü `$PITWALL_URL` və `$PITWALL_TOKEN`-i agentin mühitindən götürür və sorğuları serverə ötürür. Server restart olanda körpü MCP sessiyasını özü yenidən qurur. |

- `--apply`-sız işlədəndə komandalar yalnız göstərilir, icra olunmur.
- agy üçün `pitwall-runner` agy-nin `PATH`-ında olmalıdır (yuxarıdakı quraşdırma bunu edir).
- Tapşırıqlarda agentin adı `<agent>@<üzv>` olur, məsələn `claude@besir`.

### Yoxla

1. Lövhəni aç və yeni terminal kartı yarat. Kart sənin runner-ində açılmalıdır.
2. Ola biləcək xətalar:

| Xəta | Səbəb |
|---|---|
| «runner qoşulu deyil: kompüterində pitwall-runner-i işə sal» | Runner işləmir və ya hələ qoşulmayıb. |
| «claude bu kompüterdə tapılmadı» | Agent runner-in `PATH`-ında yoxdur. systemd-də bu, `runner.env`-dəki `PATH`-dır. |
| Runner `no server: …` və ya `no token: …` deyib çıxır | `runner.toml` yoxdur və ya orada `server`/`token` yoxdur. |
| Runner `chmod 600` deyib çıxır | Tokenli `runner.toml` başqalarına oxunur. `chmod 600 ~/.config/pitwall/runner.toml` et. |
| Runner `line N: …` deyib çıxır | `runner.toml`-un N-ci sətri `açar = "dəyər"` formasında deyil. Windows-da faylı `-Encoding ascii` ilə yaz. |
| Runner `401` ilə çıxır | Token səhvdir və ya yenilənib. |
| Runner `Refused` ilə çıxır | Runner-in protokol versiyası serverinkindən fərqlidir. Runner-i son release-ə yenilə. |
| Runner hər dəfə 1, 2, 4 … 30 s fasilə ilə yenidən qoşulur | Server əlçatan deyil (deploy gedir, domen və ya DNS səhvdir). Deploy bitəndə özü qoşulur. |

### Yenilə

Yeni release çıxanda runner-in binarını dəyiş. Bəzi imkanlar yalnız yeni runner-də işləyir: klonlama, kartın dəyişiklikləri, token yenilənəndə gözləmə. Köhnə runner-də server bunu deyir: «… köhnədir: pitwall-runner-i yenilə».

Runner-in serverdən köhnədirsə, lövhənin yuxarısında banner çıxır (D-021): «Runner-in köhnədir: laptop (v0.1.1) · server v0.1.2». Versiya deməyən runner və klonlamanı və ya kartın dəyişikliklərini bilməyən runner də köhnə sayılır. Banner yalnız sənin öz kompüterlərin üçün çıxır, «Necə yeniləmək» bu bölməyə aparır. Bağlasan, eyni versiyalar üçün bir daha çıxmır.

> Runner bağlananda onun açdığı terminallar da bağlanır. Əvvəlcə agentlərin işini bitir və ya onları dayandır.

`runner.toml` və token dəyişmir: yeni binar eyni faylı oxuyur.

**v0.1.3-dən: `pitwall-runner update`** (D-021, T-191). Runner özünü yeniləyir:

```sh
pitwall-runner update --check   # yeni versiya varmı: «… 0.1.4 is out» və ya «… is the latest release»
pitwall-runner update           # endirir, yoxlayır, binarı dəyişir
systemctl --user restart pitwall-runner   # Windows: Stop-ScheduledTask / Start-ScheduledTask 'Pitwall runner'
```

Əmr belə işləyir:
- GitHub-dan son release-i tapır: `releases/latest`-in göstərdiyi tag. Versiya səndəkindən yeni deyilsə, heç nə etmir.
- Öz OS-u üçün faylı (`pitwall-runner-linux-x86_64` və ya `pitwall-runner-windows-x86_64.exe`) və `SHA256SUMS`-u endirir. Faylın SHA-256-sı siyahıdakı ilə uyğun gəlməsə, xəta verir və binar dəyişmir.
- Yeni faylı işləyən binarın yanına yazır, sonra onun adını dəyişib köhnəsinin yerinə qoyur. Ona görə yolda heç vaxt yarımçıq fayl olmur. Windows işləyən `.exe`-ni dəyişməyə qoymur, amma adını dəyişməyə qoyur: köhnəsi `pitwall-runner.old.exe` olur, runner növbəti dəfə başlayanda onu silir.
- Runner işləyirsə, əmr bunu deyir (Linux-da pid ilə). İşləyən runner köhnə versiyada qalır, yeni versiya yenidən başlayanda işləyir. Yenidən başlayanda onun terminalları bağlanır, ona görə bunu agentlər işini bitirəndən sonra et.
- Binar başqasınındırsa (məs. `/usr/local/bin`, root-un), yazmaq olmur və əmr xəta verir. Onda aşağıdakı kimi əl ilə yenilə.

**v0.1.4: GitHub paneli** (D-023, T-195). Root-un runner-i öz kompüterindəki `gh` ilə GitHub panelinə cavab verir. Root-un kompüterində bunlar lazımdır:
1. `gh` olsun (Arch-da `pacman -S github-cli`, və ya rəsmi release-in `gh` faylı `~/.local/bin`-də);
2. bir dəfə `gh auth login` edilsin;
3. runner 0.1.4 olsun: `pitwall-runner update`, sonra runner-i yenidən başlat.

Runner `gh`-ı başlayanda axtarır: `gh`-ı sonradan quraşdırmısansa, runner-i yenidən başlat. 

**v0.1.6: hər üzvün öz GitHub-ı** (D-025, T-209). Hər üzv paneldə «GitHub-a qoşul» düyməsi ilə öz hesabını qoşur, runner github.com repo-larını həmin girişlə klonlayır. Üzvün kompüterində `gh` və runner 0.1.6 lazımdır (`pitwall-runner update`, sonra yenidən başlat). `gh`-ı sonradan quraşdırsan, runner-i yenidən başlatmaq lazım deyil.

**v0.1.5: repo kartı** (D-024, T-196). Runner kanvadakı repo kartına üzvün öz klonunun git vəziyyətini göndərir: branch, `origin`-dən önə və ya geri, commit edilməmiş fayllar, son commit-lər. Köhnə runner-də kart fayl ağacını yenə göstərir, git hissəsində isə «runner-i yenilə» yazır. Hər üzv `pitwall-runner update` edib runner-i yenidən başladır.

v0.1.2 və əvvəlki runner-də `update` əmri yoxdur. Onları bir dəfə əl ilə yenilə.

Linux:

```sh
systemctl --user stop pitwall-runner      # systemd-siz işləyirsə: runner-in pəncərəsində Ctrl+C
curl -fL -o ~/.local/bin/pitwall-runner.new \
  https://github.com/Kadimoff/pitwall/releases/latest/download/pitwall-runner-linux-x86_64
chmod +x ~/.local/bin/pitwall-runner.new
mv ~/.local/bin/pitwall-runner.new ~/.local/bin/pitwall-runner
pitwall-runner --version
systemctl --user start pitwall-runner     # systemd-siz: pitwall-runner
```

Windows (PowerShell). İşləyən `.exe` kilidli olur, ona görə əvvəlcə runner-i bağla: pəncərəsində Ctrl+C və ya `Stop-ScheduledTask 'Pitwall runner'`.

```powershell
$dir = "$env:LOCALAPPDATA\Programs\Pitwall"
Invoke-WebRequest -UseBasicParsing -OutFile "$dir\pitwall-runner.exe" `
  https://github.com/Kadimoff/pitwall/releases/latest/download/pitwall-runner-windows-x86_64.exe
pitwall-runner --version
pitwall-runner      # və ya: Start-ScheduledTask 'Pitwall runner'
```

Yoxla: lövhədə «Üzvlər» panelini aç. Kompüterinin yanında yeni versiya görünməlidir, məs. `v0.1.2`.

## 10. Runner release-i (saxlayanlar üçün)

`.github/workflows/release.yml` `v*` tag-ı push ediləndə işə düşür:

```sh
git tag v0.2.0
git push origin v0.2.0
```

Tag `Cargo.toml`-dakı workspace versiyası ilə eyni olsun: `version = "0.2.0"` → `v0.2.0`. Runner versiyasını bu rəqəmlə deyir və Üzvlər paneli onu göstərir. Əvvəlcə versiyanı qaldır, commit et, sonra tag qoy.

Server də özünü bu rəqəmlə tanıdır (`/api/me` → `version`). Səhifə runner-i serverdən köhnə olan üzvə banner göstərir. Ona görə versiyanı tag-dan dərhal əvvəl qaldır: commit `main`-ə düşən kimi Coolify yeni server qurur, release isə tag-dan sonra çıxır.

Bu, iki fayl qurur və onları tag-ın GitHub Release-inə `SHA256SUMS` ilə birlikdə qoyur:

| Fayl | Hədəf |
|---|---|
| `pitwall-runner-linux-x86_64` | `x86_64-unknown-linux-musl`, statik |
| `pitwall-runner-windows-x86_64.exe` | `x86_64-pc-windows-msvc`, statik C runtime |

- `-` olan tag (məs. `v0.2.0-rc.1`) pre-release olur.
- Tag-sız yoxlamaq üçün: Actions → Release → **Run workflow**. Bu, faylları yalnız qurur və run-ın artefaktı kimi saxlayır, release yaratmır.
- Server image-inin release-ə aidiyyəti yoxdur: Coolify onu `main`-dən özü qurur.

## 11. Lokal yoxlama

Image-i Coolify-sız, öz kompüterində yoxlamaq üçün:

```sh
docker build -t pitwall .

# Lokal rejim (girişsiz, yalnız 127.0.0.1): http://127.0.0.1:7791
docker run --rm --network host pitwall pitwall serve --local --port 7791

# Server rejimi: http://127.0.0.1:7790 (root tokeni ilə daxil ol: echo "$PITWALL_ROOT_TOKEN")
export PITWALL_ROOT_TOKEN="$(openssl rand -hex 32)"
docker run --rm \
  -e PITWALL_PUBLIC_URL=http://127.0.0.1:7790 \
  -e PITWALL_ROOT_TOKEN \
  -v pitwall-test:/data -p 7790:7777 pitwall
```

`-e PITWALL_ROOT_TOKEN` dəyəri olmadan yazılıb: Docker onu shell-in env-indən götürür, ona görə token komanda sətrinə düşmür.

- Bu nümunə named volume işlədir. Volume sahibini image-dən götürür, ona görə əlavə ayar lazım deyil.
- Volume əvəzinə host qovluğu (`-v /tmp/pitwall-data:/data`) işlətmək olar:
  - adi Docker-də `--user "$(id -u):$(id -g)"` əlavə et. `HOME=/data` olduğu üçün image istənilən uid ilə işləyir;
  - rootless Docker-də qovluğu konteynerin istifadəçisinə ver: `docker run --rm -u 0 -v /tmp/pitwall-data:/data pitwall chown 10001:10001 /data`.
- Lövhədəki `pitwall serve --local` 7777-ni tutur. Ona görə nümunələr başqa portları işlədir.
- Rootless Docker-də build zamanı DNS işləmirsə (`Temporary failure resolving`), `docker build --network host -t pitwall .` işlət.

## 12. Problemlər

| Əlamət | Səbəb və həll |
|---|---|
| Konteyner dərhal dayanır, logda `pitwall serve needs a mode` | `PITWALL_PUBLIC_URL` yoxdur (§4). |
| Logda `server mode needs PITWALL_ROOT_TOKEN` və ya `PITWALL_ROOT_TOKEN must be at least 32 characters` | Root tokeni yoxdur və ya qısadır (§4). |
| Logda `PITWALL_ROOT_TOKEN may hold letters, digits and punctuation, but no spaces…` | Tokendə icazəsiz simvol var. Onu `openssl rand -hex 32` ilə yenidən yarat. |
| Brauzerdə `403` | `PITWALL_PUBLIC_URL` brauzerdəki ünvanla eyni deyil: `http`/`https`, `www`, sonda `/`. |
| Logda `/data` üçün `Permission denied` | Directory Mount işlədilib. `chown -R 10001:10001` et (§3). |
| Deploy «unhealthy» ilə geri qayıdır | Konteynerin loguna bax. Çox vaxt səbəb env-dir. |
| WebSocket 60 s-də qırılır | Traefik `readTimeout` (§6). |
| Build `rustc … (signal: 9)` və ya `(signal: 15)` ilə dayanır | Build zamanı yaddaş çatmır. `CARGO_BUILD_JOBS=1` build dəyişənini əlavə et (§1). |
| Hər build uzun çəkir | Build kəşi silinib. Bu, Coolify-ın «Docker cleanup» funksiyasının işidir və normaldır. |
