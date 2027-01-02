# Pitwall özünü lokalda inkişaf etdirir

Lövhədəki agentlər Pitwall-un öz kodunu dəyişir, sən isə `localhost`-da nəticəni görürsən (T-211). Bunun üçün iki nüsxə var:

| | Sabit lövhə | Sınaq lövhəsi |
|---|---|---|
| Ünvan | `http://127.0.0.1:7777` | `http://127.0.0.1:7778` |
| Nə işləyir | `~/.local/bin/pitwall` (release), `pitwall-local.service` | iş ağacındakı kod (`target/debug`, `web/dist`) |
| Kim üçün | Main, agentlər, tapşırıqlar | yazılan kodu yoxlamaq |
| Faylları | `.pitwall/`, `obsidian/`, agent tokenləri | `~/.local/share/pitwall/dev-board` (hamısı ayrıca) |

Sabit lövhə öz səhifəsini binarın içindən verir. Bunun üçün servis `--web-dir`-ə olmayan bir qovluq alır, yoxsa `npm run build` onun səhifəsini də dəyişərdi.

## Dövr

1. Sabit lövhədə Main-ə işi yaz. O, tapşırığı götürür və kodu dəyişir.
2. Nəticəyə canlı bax:
   - **yalnız səhifə (`web/`):** `npm --prefix web run dev`, sonra `http://127.0.0.1:5173`. Hər yadda saxlama dərhal görünür. Səhifə sabit lövhənin serverinə və kartlarına bağlıdır: orada etdiyin dəyişiklik əsl lövhədədir;
   - **server də (`crates/`):** `scripts/dev-board.sh`, sonra `http://127.0.0.1:7778`. Orada açılan agentlər də yalnız sınaq lövhəsinin tapşırıqlarını görür.
3. Hazır olanda `scripts/install-local.sh`:
   - səhifəni qurur, node və Rust testlərini işlədir, release binarını yığır;
   - ekranda pəncərə açır: nə quraşdırılır, açıq terminallar bağlanacaq, yoxsa davam edəcək;
   - «Quraşdır» basılsa, binarı dəyişir və servisi yenidən başladır;
   - yeni versiya qalxmasa, köhnəsini geri qoyur.
4. Terminallar tmux-dadırsa (aşağıda), Main və agentlər yenidən başlamadan sonra da işləyir və kartlar onlara yenidən qoşulur. tmux-suz yenidən başlama onları bağlayır: kartda «Söhbəti davam et» Main-i qaldığı yerdən açır.

Quraşdırmanın jurnalı: `~/.local/state/pitwall/install/install.log`. Əvvəlki binar həmin qovluqda `pitwall.prev`-dir.

## Nə qoruyur, nə qorumur

- Quraşdırmanı agent başlada bilər, amma pəncərədəki düyməni yalnız ekranın qarşısındakı insan basır. 10 dəqiqə cavab olmasa, heç nə dəyişmir.
- Bu, səhvə qarşı qoruyucudur, sandbox deyil. Agentlər sənin istifadəçinlə işləyir və `~/.local/bin`-ə özləri də yaza bilərlər; bunu onlara `AGENTS.md` qadağan edir.
- Commit, push və deploy bu dövrdə yoxdur, onlar insanındır.
- 8 GB RAM-lı kompüterdə eyni anda ən çoxu 2 işçi agent və bir Rust build-i işlət.

## Servis

`~/.config/systemd/user/pitwall-local.service`:

```ini
[Service]
WorkingDirectory=%h/Desktop/Orch
Environment=PITWALL_TMUX=1
ExecStart=%h/.local/bin/pitwall serve --local --web-dir %h/.local/share/pitwall/built-in
Restart=on-failure
```

`built-in` qovluğu yoxdur və yaradılmamalıdır: o olmayanda server binarın içindəki səhifəni verir.

`PITWALL_TMUX=1` terminalları Pitwall-dan uzun yaşadır (T-220, `docs/texniki-sənəd.md` §5.30). tmux 3.8 və ya yeni lazımdır. Onu yandırandan əvvəl açılmış terminallar tmux-da deyil: ilk yenidən başlama onları bağlayır.
