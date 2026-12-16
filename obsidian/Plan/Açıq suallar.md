---
tags: [plan]
updated: 2026-12-14
---
# Açıq suallar

Cavab verilən suallar [[Qərarlar]]-a köçürülür.

- [x] **Q-001 Lisenziya:** MIT, yoxsa Apache-2.0? Cavab: ikisi də, `MIT OR Apache-2.0` ([[Qərarlar#D-013 — Lisenziya: MIT və ya Apache-2.0, müəllif Gadim Gadimov|D-013]]).
- [x] **Q-002 Ad:** `Orch` qalsın? Cavab: ad **Pitwall** oldu ([[Qərarlar#D-012 — Layihənin açıq adı: Pitwall|D-012]]); `orch` əmri uyğunluq üçün qalır.
- [ ] **Q-003 Rust təcrübəsi:** kodda nə qədər şərh yazılacağı bundan asılıdır.
- [ ] **Q-004 agy-nin sərhədi:** agy yalnız `web/` qovluğuna toxunsun? Mind map-də bu qovluq `frontend/` adlanırdı.
- [ ] **Q-005 Codex:** backend rolunda Codex istifadə olunacaq? Olunmasa, backend-i claude yazır, review-u insan edir.
- [ ] **Q-006 Zoom spike-ın nəticəsi:** React Flow + xterm.js zoom-da yaxşı işləməsə, alternativ nə olacaq? T-004-dən sonra qərar verilir.
- [ ] **Q-007 Komanda üçün vault sinxronu:** git, yoxsa başqa üsul? Mərhələ 7-yə aiddir.
- [ ] **Q-008 Dil:** kod şərhləri, CLI mesajları və README hansı dildə olsun? T-001-də kod ingiliscə (open source konvensiyası), sənədlər isə azərbaycanca yazıldı. Təklif: kod və README ingiliscə, vault azərbaycanca.
- [ ] **Q-009 T-045 və T-047-nin taleyi:** claude bu iki tapşırığı `owner` qoymadan yaratdı. claude-da `frontend` rolu yoxdur, ona görə onları götürə bilmir. İş [[T-049]] və [[T-050]] kimi, `owner: claude` ilə yenidən yaradılıb görülür. Tapşırığı bağlamaq üçün MCP aləti yoxdur, odur ki T-045 və T-047 `todo`-da qalır. Variantlar: (a) insan iki faylı silsin (server işləmirkən); (b) protokola «ləğv et» (`cancelled`) statusu əlavə olunsun; (c) claude-a `frontend` rolu verilsin, o zaman bu səhv bir daha olmaz. Təklif: (b) və (c).
  - 2026-12-15 11:3x: «agy 1» T-045-i səhvən götürdü (claude 1-in yolunu azmış mesajı ucbatından) və kod dəyişmədən review-a verdi: «T-049-un təkrarıdır». Fayllara toxunulmayıb. T-045 indi `review`-dadır: qəbul etsən `done` olur, bu da (a)-sız bağlamaq yoludur.
- [ ] **Q-010 İlan dizaynı: iki dublikat plan.** «İlanı ultra dizaynlı et» əmri iki orkestratora birdən getdi. claude 1 [[T-059]] (dizayn sistemi, UI), [[T-060]] (renderer, lab) və [[T-062]] (birləşdirmə) yaratdı. İşçilər işləyir: «agy 1» və «Animasiya». claude 2 eyni iş üçün [[T-061]], [[T-063]], [[T-064]] (+ WebAudio səs) və [[T-065]] yaratdı. Faylları eynidir; indi server toqquşmaya görə onları götürtmür, amma claude 1-in tapşırıqları bitəndə götürmək mümkün olacaq. Təklif: T-061, T-063, T-065-i sil (server işləmirkən) və ya Q-009(b)-dəki «ləğv et» statusu gələndə bağla. T-064-dəki səs ideyası T-062-dən sonra ayrıca tapşırıq olsun. Gələcək üçün: lövhədə bir əmr yalnız bir orkestratora getsin.
- [ ] **Q-011 Yeni terminal kursoru götürsünmü?** Sol paneldən və ya «Yeni terminal» ilə yerləşdirilən terminal indi fokus almır. İnsan dərhal yazmağa başlasa, hərflər lövhənin tək düymələri kimi işləyir: E pozanı açır, T son agenti yerləşdirmə rejiminə salır, shell isə heç nə almır (T-123-də ölçüldü, S-117). Variantlar: (a) yeni terminal kursoru özü götürsün (kart seçilir, xterm fokuslanır); (b) indiki kimi qalsın, kart yanında qısa «yazmaq üçün klik et» ipucu çıxsın. Təklif: (a). Bir əmrlə bir neçə kart açılanda (Spawn 4) kursoru sonuncu götürsün.
