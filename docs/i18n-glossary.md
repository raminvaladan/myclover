# MY CLOVER — Translation Glossary & Tone Guide

Companion to [docs/i18n-plan.md](./i18n-plan.md). This is the **frozen
terminology** + voice reference every translation must follow (Quality Charter,
pillars 1–2). When a term has a canonical translation here, use it everywhere —
never introduce synonyms.

## Tone & register
- **Persian (fa):** respectful-but-warm **formal** — address the user as «شما»;
  verbs in the «…ـید» form (وارد شوید، کلیک کنید). Confident, clear, trustworthy.
  No slang, no machine-literal phrasing.
- **General voice:** plain and direct; short sentences; benefit-first. Matches the
  brand line "Host Lotteries. Build Fortune."
- **Punctuation (fa):** use the Persian comma «،» and question mark «؟».

## Do NOT translate (keep as-is)
Brand & chain terms: `MY CLOVER`, `USDT`, `TRON`, `TRC-20`, `TX hash`, wallet
addresses, `QR`. Amounts stay Western digits for now (native-digit decision is
deferred to Phase 5 — see plan open items).

## Frozen terms
| English | فارسی (fa) | Notes |
|---|---|---|
| Lottery | قرعه‌کشی | the core product noun — **not** «لاتاری» |
| Ticket | بلیت | |
| Winner | برنده | |
| Prize | جایزه | |
| Wallet | کیف پول | |
| Balance | موجودی | |
| Deposit | واریز | |
| Withdraw / Withdrawal | برداشت | |
| Refund | بازپرداخت | |
| Fee | کارمزد | platform fee → کارمزد پلتفرم · network fee → کارمزد شبکه |
| Host / Creator | میزبان / سازنده | the creator role → سازنده |
| Referral | معرفی | referral code → کد معرف |
| On-chain | روی زنجیره | |
| Subscription | اشتراک | |
| Pro / Premium | ویژه | "Get Premium" → تهیه اشتراک ویژه |
| Notification | اعلان | |
| Account | حساب | |
| Dashboard | داشبورد | |

## Shared status & transaction labels
| English | fa | key |
|---|---|---|
| Active | فعال | `status.active` |
| Drawing | در حال قرعه‌کشی | `status.drawing` |
| Completed | تکمیل شده | `status.completed` |
| Cancelled | لغو شده | `status.cancelled` |
| Deposit | واریز | `tx.deposit` |
| Prize Won | جایزه برده‌شده | `tx.prize` |
| Creator Earnings | درآمد سازنده | `tx.creatorFee` |
| Refund | بازپرداخت | `tx.refund` |
| Ticket Purchase | خرید بلیت | `tx.ticketPurchase` |
| Withdrawal | برداشت | `tx.withdrawal` |
| Platform Fee | کارمزد پلتفرم | `tx.platformFee` |
| Network Fee | کارمزد شبکه | `tx.networkFee` |

## Arabic (ar) & Hebrew (he) — frozen terms (added session 34, batch 1)

**Tone — Arabic (ar):** Modern Standard Arabic (فصحى/MSA), clear and professional, no
dialect. Arabic punctuation: comma «،», question mark «؟». **Tone — Hebrew (he):** standard
modern Hebrew, professional; plural imperative where natural (התחברו, צרו), singular where the
English source is singular. Standard Latin punctuation. **Both:** Western digits (0-9) in
static text for now (matches the fa "Western for now" decision); dynamic `#`/`{count}` are
shaped per-locale by next-intl. Brand/chain stay Latin (MY CLOVER, USDT, TRON, TRC-20).
**Arrows are NOT flipped** (app is LTR — `←`/`→` keep their English direction/position).

| English | العربية (ar) | עברית (he) |
|---|---|---|
| Lottery / Lotteries | يانصيب / يانصيبات | הגרלה / הגרלות |
| Ticket | تذكرة | כרטיס |
| Winner | فائز | זוכה |
| Prize | جائزة | פרס |
| Wallet | محفظة | ארנק |
| Balance | الرصيد | יתרה |
| Deposit | إيداع | הפקדה |
| Withdraw / Withdrawal | سحب | משיכה |
| Refund | استرداد | החזר |
| Fee | رسوم | עמלה |
| Platform / Network fee | رسوم المنصة / رسوم الشبكة | עמלת פלטפורמה / עמלת רשת |
| Host / Creator | مضيف / منشئ | מארח / יוצר |
| Referral | إحالة | הפניה |
| On-chain | على السلسلة | על-השרשרת |
| Subscription | اشتراك | מנוי |
| Pro (plan name) | برو | פרו |
| Notification | إشعار | התראה |
| Account | حساب | חשבון |
| Dashboard | لوحة التحكم | לוח בקרה |
| Draw / Drawing (status) | السحب / قيد السحب | הגרלה / בהגרלה |

**Plurals:** Arabic uses the full 6 CLDR categories (`zero/one/two/few/many/other`); Hebrew
uses `one/other` (its `two`/`many` fall back to the `other` plural form). Branches start with
a non-Latin word or `#` so `i18n:check`'s var-regex never miscounts them.

## German (de) & French (fr) — frozen terms (added session 35, batch 2)

**Tone — German (de):** informal **«du»** (the modern German fintech/app norm — N26,
Trade Republic — and it fits the playful English voice). Clear, friendly, trustworthy.
**Tone — French (fr):** formal **«vous»** (standard professional French UI). **Both:**
Western digits; brand/chain stay Latin (MY CLOVER, USDT, TRON, TRC-20); arrows NOT flipped
(Latin LTR); plural is simple `one/other` (correct for both — fr `one`={0,1}). No new font:
both use Geist (no `layout.tsx`/CSS change).

| English | Deutsch (de) | Français (fr) |
|---|---|---|
| Lottery / Lotteries | Lotterie / Lotterien | Loterie / Loteries |
| Ticket | Ticket | Ticket |
| Winner | Gewinner | Gagnant |
| **Prize** (disambig.) | **Gewinn** | **Lot** |
| **Prize Pool** | **Gewinnpool** | **Cagnotte** |
| **Price** (disambig.) | **Preis** | **Prix** |
| Wallet | Wallet | Portefeuille |
| Balance | Guthaben | Solde |
| Deposit | Einzahlung | Dépôt |
| Withdraw / Withdrawal | Auszahlung | Retrait |
| Refund | Rückerstattung | Remboursement |
| Fee | Gebühr | Frais |
| Platform / Network fee | Plattformgebühr / Netzwerkgebühr | Frais de plateforme / Frais de réseau |
| Host / Creator | Gastgeber / Ersteller | Hôte / Créateur |
| Referral | Empfehlung | Parrainage |
| On-chain | on-chain | on-chain |
| Subscription | Abo | Abonnement |
| Pro (plan name) | Pro | Pro |
| Notification | Benachrichtigung | Notification |
| Account | Konto | Compte |
| Dashboard | Dashboard | Tableau de bord |
| Draw / Drawing (status) | Ziehung / Ziehung läuft | Tirage / Tirage en cours |

**prize ≠ price:** German "Preis" means *both*, so prize is frozen as **Gewinn** to keep them
distinct. French "prix" also means both, so prize is **Lot** and the pool is **Cagnotte**.

## Italian (it) & Romanian (ro) — frozen terms (added session 36, batch 3)

**Tone — Italian (it):** informal **«tu»** (the modern Italian app/consumer norm; matches the
playful English voice). Clear, friendly, trustworthy. **Tone — Romanian (ro):** **polite/formal**
— 2nd-person-plural «dumneavoastră» imperatives (Conectați-vă, Creați, Salvați), the standard
register for Romanian finance/SaaS UI (pairs with fr=vous). **Both:** Western digits; brand/chain
stay Latin (MY CLOVER, USDT, TRON, TRC-20); arrows NOT flipped (Latin LTR); Pro stays "Pro".

**Fonts / plurals:** `it` is plain Latin → Geist `latin`, plural `one/other`. **`ro` needed
`'latin-ext'` added to the Geist `subsets`** in `app/layout.tsx` (for `ș ț ă î â`; no `[lang]`
rule — Geist is the body default), and uses the **3-form CLDR plural `one/few/other`**: `one`=1
(un bilet), `few`=0 and 2–19 (2 bilete), `other`=20+ with the linking word «de» (20 de bilete).
All plural branches start with `#` so `i18n:check` doesn't miscount.

| English | Italiano (it) | Română (ro) |
|---|---|---|
| Lottery / Lotteries | Lotteria / Lotterie | Loterie / Loterii |
| Ticket | Biglietto | Bilet |
| Winner | Vincitore | Câștigător |
| **Prize** (disambig.) | **Premio** | **Premiu** |
| **Prize Pool** | **Montepremi** | **Fond de premii** |
| **Price** (disambig.) | **Prezzo** | **Preț** |
| Wallet | Portafoglio | Portofel |
| Balance | Saldo | Sold |
| Deposit | Deposito | Depunere |
| Withdraw / Withdrawal | Prelievo | Retragere |
| Refund | Rimborso | Rambursare |
| Fee | Commissione | Comision |
| Platform / Network fee | Commissione della piattaforma / di rete | Comision de platformă / de rețea |
| Host / Creator | Host (vb. ospitare) / Creatore | Gazdă (vb. a găzdui) / Creator |
| Referral | Invito (codice invito) | Recomandare (cod de recomandare) |
| On-chain | on-chain | on-chain |
| Subscription | Abbonamento | Abonament |
| Pro (plan name) | Pro | Pro |
| Notification | Notifica | Notificare |
| Account | Account | Cont |
| Dashboard | Dashboard | Panou de control |
| Draw / Drawing (status) | Estrazione / Estrazione in corso | Extragere / În extragere |

**prize ≠ price:** both languages distinguish them natively (it Premio ≠ Prezzo, ro Premiu ≠ Preț),
so no workaround is needed (unlike de/fr). **Confidence:** `it` 🟢 high; **`ro` 🟡 good but native
review recommended** (per plan §4 confidence tiers).

## Turkish (tr) & Spanish (es) — frozen terms (added session 37, batch 4)

**Tone — Turkish (tr):** informal **«sen»** (modern Turkish app/fintech norm; matches the playful EN
voice). 2nd-singular imperatives (Giriş yap, Oluştur, Kaydet). **Tone — Spanish (es):** informal **«tú»**
(neutral Latin-American Spanish, es-419 — the dominant consumer-app register; not «vos», not formal «usted»).
**Both:** Western digits; brand/chain stay Latin; arrows NOT flipped; Pro stays "Pro".

**Fonts / plurals:** both covered by **existing Geist** — `tr` via `latin-ext` (`ç ğ ı İ ş ö ü`), `es` via
`latin` (`á é í ó ú ñ ¿ ¡`) — **no font work**. Plural `one/other` for both: **Turkish nouns don't pluralise
after a number** (1 bilet / 5 bilet) so its `one` and `other` branches are identical; Spanish `one`=1,
`other`=rest. All plural branches start with `#`. **Note:** `vi` (Vietnamese) was planned for this batch but
**dropped** — Geist has no `vietnamese` subset, so it needs a dedicated font (deferred); `es` took its slot.

| English | Türkçe (tr) | Español (es, LatAm) |
|---|---|---|
| Lottery / Lotteries | Çekiliş / Çekilişler | Lotería / Loterías |
| Ticket | Bilet | Boleto |
| Winner | Kazanan | Ganador |
| **Prize** | **Ödül** | **Premio** |
| **Prize Pool** | **Ödül havuzu** | **Fondo de premios** |
| **Price** | **Fiyat** | **Precio** |
| Wallet | Cüzdan | Billetera |
| Balance | Bakiye | Saldo |
| Deposit | Para yatırma | Depósito |
| Withdraw / Withdrawal | Para çekme | Retiro |
| Refund | İade | Reembolso |
| Fee | Ücret | Comisión |
| Platform / Network fee | Platform ücreti / Ağ ücreti | Comisión de la plataforma / de red |
| Host / Creator | Ev sahibi (host: düzenlemek) / Oluşturan | Anfitrión (host: alojar) / Creador |
| Referral | Davet (davet kodu) | Invitación (código de invitación) |
| On-chain | on-chain | on-chain |
| Subscription | Abonelik | Suscripción |
| Pro (plan name) | Pro | Pro |
| Notification | Bildirim | Notificación |
| Account | Hesap | Cuenta |
| Dashboard | Panel | Panel |
| Draw / Drawing (status) | Çekiliş / Çekiliyor | Sorteo / En sorteo |

**Disambiguation:** tr keeps **Çekiliş** for the lottery and **Çekiliyor** ("being drawn") for the in-progress
status, so the noun and the status don't collide. **Confidence:** `tr` 🟢 high, `es` 🟢 high (per plan §4).

## Portuguese — Brazil (pt-BR) & Portugal (pt-PT) — frozen terms (added session 38, batch 5)

**Tone — pt-BR:** informal **«você»** (the universal Brazilian register; «você» governs 3rd-person verbs,
regional "tu" avoided). **Tone — pt-PT:** **formal / polite 3rd-person «você»** (Ramin's call — the standard
European-Portuguese software register, Microsoft/Apple PT-PT style; subject often dropped, verbs 3rd-person).
Both registers share 3rd-person morphology, so **the two locales are distinguished by spelling, vocabulary and
grammar register — not by conjugation.** **Both:** Western digits; brand/chain stay Latin (MY CLOVER, USDT,
TRON, TRC-20); arrows NOT flipped; Pro stays "Pro".

**Fonts / plurals:** both plain Latin → **existing Geist `latin`** (`ã õ ç á é í ó ú â ê ô à`) — **no font
work**. Plural `one/other` for both (`one`=1). All plural branches start with `#`.

**The BR ↔ PT split (what keeps the two genuinely distinct):**
- **Spelling** — BR circumflex vs PT acute on stressed vowels: **Prêmio→Prémio**, **gênero→género**; BR
  **caractere** vs PT **carácter** (singular).
- **Continuous tense** — BR gerund **«Carregando…»/«Salvando…»** vs PT **«a»+infinitive «A carregar…»/«A guardar…»**.
- **Grammar** — PT uses article+possessive (**«a sua conta»**, «o meu painel») and **«para si» / «-lhe»**;
  BR uses bare possessive («sua conta») and **«para você» / «te»**.

| English | Português BR (pt-BR) | Português PT (pt-PT) |
|---|---|---|
| Lottery / Lotteries | **Loteria / Loterias** | **Lotaria / Lotarias** |
| Ticket | Bilhete | Bilhete |
| Winner | **Ganhador** | **Vencedor** |
| **Prize** (disambig.) | **Prêmio** | **Prémio** |
| **Prize Pool** | **Prêmio acumulado** | **Prémio acumulado** |
| **Price** (disambig.) | Preço | Preço |
| Wallet | Carteira | Carteira |
| Balance | Saldo | Saldo |
| Deposit | Depósito | Depósito |
| Withdraw / Withdrawal | **Sacar / Saque** | **Levantar / Levantamento** |
| Refund | Reembolso | Reembolso |
| Fee | Taxa | Taxa |
| Platform / Network fee | Taxa da plataforma / Taxa de rede | Taxa da plataforma / Taxa de rede |
| Host (verb) / Creator | **Hospedar** / Criador | **Alojar** / Criador |
| Referral | **Indicação (código de indicação)** | **Referência (código de referência)** |
| On-chain | on-chain | on-chain |
| Subscription | **Assinatura** | **Subscrição** |
| Pro (plan name) | Pro | Pro |
| Notification | Notificação | Notificação |
| Account | Conta | Conta |
| Dashboard | Painel | Painel |
| Draw / Drawing (status) | Sorteio / Em sorteio | Sorteio / Em sorteio |

**Extra UI-vocabulary contrasts (frozen):**
| English | pt-BR | pt-PT |
|---|---|---|
| User / Username | **Usuário / Nome de usuário** | **Utilizador / Nome de utilizador** |
| Password | **Senha** | **Palavra-passe** |
| Save / Delete / Next | **Salvar / Excluir / Avançar** | **Guardar / Eliminar / Seguinte** |
| Share / Search | **Compartilhar / Buscar** | **Partilhar / Pesquisar** |
| Features / Support | **Recursos / Suporte** | **Funcionalidades / Apoio** |
| Download / by default | **Baixar / por padrão** | **Transferir / por defeito** |
| live / anywhere | **ao vivo / qualquer lugar** | **em direto / qualquer lado** |
| App (mobile) | **Aplicativo** | **Aplicação** |

**prize ≠ price:** Portuguese distinguishes them natively (Prêmio/Prémio ≠ Preço), so no de/fr-style
workaround is needed. **Confidence:** `pt-BR` 🟢 high; `pt-PT` 🟢 high (formal register per Ramin).

## Russian (ru) & Ukrainian (uk) — frozen terms (added session 39, batch 6)

**Tone — both formal** (Ramin's call): ru **«вы»**, uk **«ви»** — 2nd-person-plural verbs & imperatives
(ru Войдите/Создайте/Сохраните; uk Увійдіть/Створіть/Збережіть), the trust register for finance UI (pairs with
fr=vous, ro=dumneavoastră, pt-PT). **Both:** Western digits; brand/chain stay Latin; `on-chain` stays Latin;
`blockchain`→блокчейн; arrows NOT flipped; Pro stays "Pro".

**Font:** Cyrillic → **`'cyrillic'` added to the Geist `subsets`** in `app/layout.tsx`
(`['latin','latin-ext','cyrillic']`) — no Noto, no `[lang]` rule (Geist is the body default).

**Plurals — CLDR 4-form `one/few/many/other`** (all 13 ICU plural strings):
- **ru:** one = 1,21,31… ; few = 2–4,22–24… (genitive singular «2 билета») ; many = 0,5–20… (genitive plural
  «5 билетов») ; other = fractions (genitive singular, == few form).
- **uk:** one = 1,21… ; few = 2–4 (nominative plural «2 квитки») ; many = 0,5–20… (genitive plural «5 квитків») ;
  other = fractions (genitive singular «1,5 квитка»). So **uk few ≠ other** (unlike ru).
- Binary paired keys (`inPlay`/`total`/`wins` `One`/`Other`, picked in JS by `===1`) → `Other` uses the genitive
  plural (the best single form for a 2-way split).
- **uk apostrophe = typographic `’` (U+2019), NOT ASCII `'`** — ASCII `'` is ICU's quote/escape char and can
  break parsing inside messages with `{vars}`.

| English | Русский (ru) | Українська (uk) |
|---|---|---|
| Lottery / Lotteries | Лотерея / Лотереи | Лотерея / Лотереї |
| Ticket | Билет | Квиток |
| Winner | Победитель | Переможець |
| **Prize** | **Приз** | **Приз** |
| **Prize Pool** | **Призовой фонд** | **Призовий фонд** |
| **Prize Won** (tx) | **Выигрыш** | **Виграш** |
| **Price** | **Цена** | **Ціна** |
| Wallet | Кошелёк | Гаманець |
| Balance | Баланс | Баланс |
| Deposit | Пополнение | Поповнення |
| Withdraw / Withdrawal | Вывод | Виведення |
| Refund | Возврат | Повернення |
| Fee | Комиссия | Комісія |
| Platform / Network fee | Комиссия платформы / сети | Комісія платформи / мережі |
| Host (organizer) / Creator | Организатор / Создатель | Організатор / Творець |
| Referral | Реферальный (код) | Реферальний (код) |
| On-chain | on-chain | on-chain |
| Subscription | Подписка | Підписка |
| Pro (plan name) | Pro | Pro |
| Notification | Уведомление | Сповіщення |
| Account | Аккаунт | Акаунт |
| Username | Имя пользователя | Ім’я користувача |
| Password | Пароль | Пароль |
| Dashboard | Панель | Панель |
| Draw / Drawing (status) | Розыгрыш | Розіграш |

**Confidence:** `ru` 🟢 high; `uk` 🟢 high.

## Bulgarian (bg) & Greek (el) — frozen terms (added session 40, batch 7)

**Tone (frozen):** both **formal** (Ramin's call). **bg** addresses the user as «Вие/Ви»
(polite plural; polite-plural imperatives on CTAs — Влезте/Създайте/Запазете); verbal nouns
are fine for compact command buttons. **el** uses the **πληθυντικός ευγενείας** (formal plural
«εσείς/Σας/σας» — Συνδεθείτε/Δημιουργήστε); verbal nouns for toolbar-style buttons
(Αποθήκευση/Διαγραφή/Αντιγραφή). **Plurals:** both 2-form CLDR `one/other` (branches start
with `#`). **Punctuation:** el question mark = «;» (Greek erotimatiko). **Loanword:**
`blockchain` → bg «блокчейн» (Cyrillic), **el keeps «blockchain» Latin** (standard in Greek
crypto writing); `on-chain` / USDT / TRON / TRC-20 / MY CLOVER stay Latin in both.

| English | Български (bg) | Ελληνικά (el) |
|---|---|---|
| Lottery / Lotteries | Лотария / Лотарии | Λαχείο / Λαχεία |
| Ticket | Билет | Λαχνός |
| Winner | Победител / Печеливш | Νικητής |
| **Prize** | **Награда** | **Έπαθλο** |
| **Prize Pool** | **Награден фонд** | **Σύνολο επάθλων** |
| **Price** | **Цена** | **Τιμή** |
| Wallet | Портфейл | Πορτοφόλι |
| Balance | Баланс | Υπόλοιπο |
| Deposit | Депозит | Κατάθεση |
| Withdraw / Withdrawal | Теглене | Ανάληψη |
| Refund | Възстановяване | Επιστροφή χρημάτων |
| Fee | Такса | Προμήθεια |
| Host (organizer) / Creator | Организатор / Създател | Διοργανωτής / Δημιουργός |
| Referral | Реферал (код) | Παραπομπή (κωδικός) |
| On-chain | on-chain | on-chain |
| Subscription | Абонамент | Συνδρομή |
| Pro (plan name) | Pro | Pro |
| Notification | Известие | Ειδοποίηση |
| Account | Акаунт | Λογαριασμός |
| Username | Потребителско име | Όνομα χρήστη |
| Password | Парола | Κωδικός |
| Dashboard | Табло | Πίνακας |
| Draw / Drawing (status) | Теглене / Тегли се | Κλήρωση / Σε κλήρωση |
| Blockchain | блокчейн | blockchain (Latin) |

**Confidence:** `bg` 🟢 high; `el` 🟢 high.

## Chinese zh-CN + zh-SG — frozen terms (added session 41, batch 8)

**Variant choice:** **Singapore (`zh-SG`) instead of Taiwan** (Ramin) → this batch is **two Simplified-Chinese
variants**. `zh-CN` = Mainland Standard; `zh-SG` = Singapore Standard Mandarin (Simplified characters, but
TW/SG-aligned vocabulary for some words). `zh-TW` (Traditional) deferred to a later batch.

**Tone (frozen):** both **formal 您** (matches ru/uk/bg/el). **Plurals:** `other`-only (Chinese has one CLDR
plural category; branches start with `#`). **CJK loanwords:** unlike the alphabetic locales (which keep
`blockchain`/`on-chain` Latin), Chinese **localizes** them — blockchain → 区块链, on-chain → 链上.
`USDT` / `TRON` / `TRC-20` / `TRX` / `MY CLOVER` / `Pro` / `Gas` / `Tronscan` / `App Store` / `Google Play` stay Latin.

**zh-CN ↔ zh-SG vocabulary forks** (Simplified chars in both; Singapore leans Taiwan-aligned):
| English | zh-CN (Mainland) | zh-SG (Singapore) |
|---|---|---|
| Information / info | 信息 | 资讯 |
| Message(s) | 消息 | 讯息 |
| Settings / Configure | 设置 / 配置 | 设定 |
| Default | 默认 | 预设 |
| Search | 搜索 | 搜寻 |
| Save | 保存 | 储存 |
| Withdraw / Withdrawal | 提现 | 提款 |
| Network (kept the same) | 网络 | 网络 |

**Shared core terms** (identical in zh-CN & zh-SG):
| English | 中文 |
|---|---|
| Lottery | 抽奖 |
| Ticket | 彩票 |
| Winner | 中奖者 |
| Prize / Prize Pool | 奖金 / 奖池 |
| Price | 价格 |
| Wallet | 钱包 |
| Balance | 余额 |
| Deposit | 充值 |
| Refund | 退款 |
| Fee | 手续费 |
| Host / Creator | 主办方 / 创建者 |
| Referral (code) | 推荐（码） |
| Subscription | 订阅 |
| Notification | 通知 |
| Account | 账户 |
| Username / Password | 用户名 / 密码 |
| Dashboard | 仪表盘 |
| Draw / Drawing (status) | 开奖 / 开奖中 |
| Blockchain / On-chain | 区块链 / 链上 |

**Confidence:** `zh-CN` 🟢 high; `zh-SG` 🟢 high (Singapore lexical set applied; a native SG review is a nice-to-have).

## Japanese (ja) & Korean (ko) — frozen terms (added session 42, batch 9)

**Tone (frozen):** both **formal/polite** (matches the ru/uk/bg/el/zh precedent). **ja** = polite
**ですます調 (teineigo)** — verbs end です/ます (サインインしています…), the standard app/finance
register; address the user as あなた. **ko** = formal **합니다체 / 존댓말** — sentence enders -습니다/-세요
(로그인하세요, 환영합니다), the trust register for Korean finance/SaaS UI; address the user as 여러분.
**Plurals:** both **`other`-only** (ja & ko each have one CLDR plural category, like Chinese; branches
start with `#` or a non-Latin word so `i18n:check`'s var-regex never miscounts). **CJK loanwords:** like
Chinese (and unlike the alphabetic locales), both **localize** the chain words — blockchain → ja
ブロックチェーン / ko 블록체인, on-chain → ja オンチェーン / ko 온체인. `USDT` / `TRON` / `TRC-20` /
`TRX` / `MY CLOVER` / `Pro` / `Gas` / `Tronscan` / `App Store` / `Google Play` stay Latin.

**Fonts:** each loads its own variable Noto family — **ja → `Noto_Sans_JP`**, **ko → `Noto_Sans_KR`**
(both confirmed variable → no explicit `weight`; `subsets:['latin']`, Kana/Kanji/Hangul via unicode-range;
same recipe as Noto Sans SC). Wired in `app/layout.tsx` (vars `--font-noto-jp` / `--font-noto-kr`) +
`[lang="ja"]`/`[lang="ko"]` rules in `globals.css` (body + `.lp`) and `auth.css` (`.au` + `em{font-style:normal}`).

| English | 日本語 (ja) | 한국어 (ko) |
|---|---|---|
| Lottery / Lotteries | 抽選 | 추첨 |
| Ticket | チケット | 티켓 |
| Winner | 当選者 | 당첨자 |
| **Prize** | **賞金** | **상금** |
| **Prize Pool** | **賞金プール** | **상금 풀** |
| **Price** | **料金 / 価格** | **요금 / 가격** |
| Wallet | ウォレット | 지갑 |
| Balance | 残高 | 잔액 |
| Deposit | 入金 | 입금 |
| Withdraw / Withdrawal | 出金 | 출금 |
| Refund | 返金 | 환불 |
| Fee | 手数料 | 수수료 |
| Platform / Network fee | プラットフォーム手数料 / ネットワーク手数料 | 플랫폼 수수료 / 네트워크 수수료 |
| Host (organizer) / Creator | 主催者 | 주최자 |
| Referral (code) | 紹介（コード） | 추천 (코드) |
| On-chain | オンチェーン | 온체인 |
| Subscription | サブスクリプション | 구독 |
| Pro (plan name) | Pro | Pro |
| Notification | 通知 | 알림 |
| Account | アカウント | 계정 |
| Username / Password | ユーザー名 / パスワード | 사용자 이름 / 비밀번호 |
| Dashboard | ダッシュボード | 대시보드 |
| Draw / Drawing (status) | 抽選 / 抽選中 | 추첨 / 추첨 중 |
| Blockchain / On-chain | ブロックチェーン / オンチェーン | 블록체인 / 온체인 |

**Note:** both collapse "Host" and "Creator" to a single natural term (ja 主催者 / ko 주최자 = organizer),
matching how the platform's creator *is* the host (zh kept them split as 主办方/创建者). **Confidence:**
`ja` 🟢 high; `ko` 🟢 high (native review a nice-to-have for marketing-voice nuance on the landing page).

## Thai (th) & Hindi (hi) — frozen terms (added session 43, batch 10)

**Tone (frozen):** **th** neutral-polite UI register — clear polite forms, **no gendered ครับ/ค่ะ particles**
(the app doesn't know the user's gender); polite imperatives on CTAs (เข้าสู่ระบบ/สร้าง/บันทึก). **hi** formal
**आप** — formal imperatives -ें/-िए (साइन इन करें/बनाएं/सहेजें), the trust register for Indian finance/SaaS UI.
**Plurals:** **th = `other`-only** (Thai has 1 CLDR category; branches start with `#`/non-Latin). **hi =
`one/other`** (`one` = {0,1}; both branches present, start with `#`/Devanagari). **Loanwords (localized in
both, like the CJK batches):** blockchain → th บล็อกเชน / hi ब्लॉकचेन, on-chain → th ออนเชน / hi ऑन-चेन.
`USDT` / `TRON` / `TRC-20` / `TRX` / `MY CLOVER` / `Pro` / `Gas` / `Tronscan` / `App Store` / `Google Play` stay Latin.

**Fonts:** each loads its own variable Noto family with a **NAMED script subset** (unlike the CJK fonts, which
have none) — **th → `Noto_Sans_Thai({subsets:['thai']})`** (`--font-noto-thai`), **hi →
`Noto_Sans_Devanagari({subsets:['devanagari']})`** (`--font-noto-deva`); both confirmed variable → no `weight`.
Wired in `app/layout.tsx` (now 9 `<html>` font classes) + `[lang="th"]`/`[lang="hi"]` rules in `globals.css`
(body + `.lp`) and `auth.css` (`.au` + `em{font-style:normal}`).

| English | ไทย (th) | हिन्दी (hi) |
|---|---|---|
| Lottery / Lotteries | ลอตเตอรี | लॉटरी |
| Ticket | ตั๋ว | टिकट |
| Winner | ผู้ชนะ | विजेता |
| **Prize** | **รางวัล** | **इनाम** |
| **Prize Pool** | **กองรางวัล** | **इनाम पूल** |
| **Price** | **ราคา** | **कीमत** |
| Wallet | กระเป๋าเงิน | वॉलेट |
| Balance | ยอดคงเหลือ | बैलेंस |
| Deposit | ฝากเงิน | जमा |
| Withdraw / Withdrawal | ถอนเงิน | निकासी |
| Refund | คืนเงิน | रिफंड |
| Fee | ค่าธรรมเนียม | शुल्क |
| Platform / Network fee | ค่าธรรมเนียมแพลตฟอร์ม / เครือข่าย | प्लेटफ़ॉर्म शुल्क / नेटवर्क शुल्क |
| Host (organizer) / Creator | ผู้จัด | आयोजक |
| Referral (code) | การแนะนำ (รหัสแนะนำ) | रेफ़रल (कोड) |
| On-chain | ออนเชน | ऑन-चेन |
| Subscription | การสมัครสมาชิก | सदस्यता |
| Pro (plan name) | Pro | Pro |
| Notification | การแจ้งเตือน | सूचना |
| Account | บัญชี | खाता |
| Username / Password | ชื่อผู้ใช้ / รหัสผ่าน | उपयोगकर्ता नाम / पासवर्ड |
| Dashboard | แดชบอร์ด | डैशबोर्ड |
| Draw / Drawing (status) | จับรางวัล / กำลังจับรางวัล | ड्रॉ / ड्रॉ हो रहा है |
| Blockchain / On-chain | บล็อกเชน / ออนเชน | ब्लॉकचेन / ऑन-चेन |

**Note:** like ja/ko, both collapse "Host" and "Creator" to a single natural term (th ผู้จัด / hi आयोजक =
organizer). **Confidence:** `th` 🟢 high; `hi` 🟢 high (native review a nice-to-have for marketing-voice nuance).

## Adding a new language
Translate every key in `messages/en.json` into `messages/<code>.json`, follow this
glossary, then run `npm run i18n:check` (must be green) before committing.
