-- ════════════════════════════════════════════════════════════════════════════════════════════════
-- Marketplace M1 — categories go live: localized, ordered, and extended for physical prizes
-- ════════════════════════════════════════════════════════════════════════════════════════════════
--
-- `lottery_categories` has existed end to end since long before this phase — table, `lotteries.category_id`,
-- a public GET endpoint and a DTO field — and nothing ever rendered it. The create wizard never sent a
-- category and no page showed one, so all 10 rows sat unused (verified: ZERO lotteries carry a category_id).
-- That is what made this migration safe to write as a reconciliation rather than a data migration.
--
-- ── The reconciliation, and the decision behind it (Ramin, 2026-08-16) ───────────────────────────
-- The 10 live rows are THEMES (Music, Travel, Education, Food & Drink, Art & Design) — they describe
-- what a cash lottery is *about*. The plan's §8 list is PRODUCT TYPES (Phones, Watches & Jewelry,
-- Home & Kitchen) — they describe what a physical prize *is*. Both are needed: the platform runs cash
-- lotteries today and product-prize lotteries from P1, and "a trip to Dubai" is genuinely Travel while
-- "a PS5" is genuinely Gaming & Consoles. So the lists are MERGED: all 10 survive, 7 product categories
-- are added, and 5 existing rows are renamed to read naturally for both (Technology → Electronics &
-- Gadgets, Gaming → Gaming & Consoles, Fashion → Fashion & Clothing, Sports → Sports & Outdoors).
--
-- 🚨 **No existing SLUG is ever changed.** Slugs are the URL (`/browse/electronics` etc.) and become
-- indexed the moment M1 ships. Renaming one later means a dead URL and a lost ranking, so the five
-- renames above change the display NAME only — `technology` stays `technology` in the path.
--
-- i18n follows the `support_categories` model exactly (`name_i18n jsonb`, one key per locale, English
-- as the fallback) rather than inventing a second convention for the same problem.
--
-- Applied BY HAND on the box:
--   ssh -i ~/.ssh/clover_server root@54.37.99.20 \
--     docker exec -i supabase-db psql -U postgres -d postgres -v ON_ERROR_STOP=1 --single-transaction \
--     < supabase/migrations/20260816210000_m1_categories_live.sql

/* ═══════════════════════════ 1. schema: i18n + ordering ═══════════════════════════ */
-- `name` (NOT NULL) stays as the English fallback so every existing reader keeps working unchanged.
ALTER TABLE public.lottery_categories ADD COLUMN IF NOT EXISTS name_i18n  jsonb;
ALTER TABLE public.lottery_categories ADD COLUMN IF NOT EXISTS sort_order integer NOT NULL DEFAULT 100;

-- The picker and the browse chips are ORDERED lists; without this they came back in whatever order the
-- planner chose, which is not stable between calls and made the UI shuffle on refresh.
CREATE INDEX IF NOT EXISTS lottery_categories_sort_idx
  ON public.lottery_categories (sort_order, name) WHERE is_active;

-- A slug is a URL. Two rows sharing one would make a category page ambiguous.
CREATE UNIQUE INDEX IF NOT EXISTS lottery_categories_slug_key ON public.lottery_categories (slug);

/* ═══════════════════════════ 2. the rows ═══════════════════════════ */
-- Upsert by SLUG, which is the stable identity — matching on `name` would create a duplicate the
-- moment a rename lands, and matching on `id` would need ids this file has no business inventing.
-- `is_active` is deliberately NOT overwritten on conflict: an operator who hid a category keeps it hidden.
INSERT INTO public.lottery_categories (id, slug, name, icon, sort_order, name_i18n, is_active) VALUES
  (gen_random_uuid(), 'technology', 'Electronics & Gadgets', '💻', 1, '{"ar": "إلكترونيات وأجهزة", "bg": "Електроника и джаджи", "de": "Elektronik & Gadgets", "el": "Ηλεκτρονικά & Gadgets", "en": "Electronics & Gadgets", "es": "Electrónica y gadgets", "fa": "الکترونیک و گجت", "fr": "Électronique et gadgets", "he": "אלקטרוניקה וגאדג''טים", "hi": "इलेक्ट्रॉनिक्स और गैजेट", "it": "Elettronica e gadget", "ja": "電化製品・ガジェット", "ko": "전자제품 & 가젯", "pt-BR": "Eletrônicos e gadgets", "pt-PT": "Eletrónica e gadgets", "ro": "Electronice și gadgeturi", "ru": "Электроника и гаджеты", "th": "อิเล็กทรอนิกส์และแกดเจ็ต", "tr": "Elektronik ve Gadget", "uk": "Електроніка та гаджети", "zh-CN": "电子产品与数码", "zh-SG": "电子产品与数码"}'::jsonb, true),
  (gen_random_uuid(), 'phones', 'Phones & Accessories', '📱', 2, '{"ar": "هواتف وإكسسوارات", "bg": "Телефони и аксесоари", "de": "Handys & Zubehör", "el": "Κινητά & Αξεσουάρ", "en": "Phones & Accessories", "es": "Móviles y accesorios", "fa": "موبایل و لوازم جانبی", "fr": "Téléphones et accessoires", "he": "טלפונים ואביזרים", "hi": "फ़ोन और एक्सेसरीज़", "it": "Telefoni e accessori", "ja": "スマホ・アクセサリー", "ko": "휴대폰 & 액세서리", "pt-BR": "Celulares e acessórios", "pt-PT": "Telemóveis e acessórios", "ro": "Telefoane și accesorii", "ru": "Телефоны и аксессуары", "th": "โทรศัพท์และอุปกรณ์เสริม", "tr": "Telefon ve Aksesuar", "uk": "Телефони та аксесуари", "zh-CN": "手机与配件", "zh-SG": "手机与配件"}'::jsonb, true),
  (gen_random_uuid(), 'gaming', 'Gaming & Consoles', '🎮', 3, '{"ar": "الألعاب وأجهزتها", "bg": "Гейминг и конзоли", "de": "Gaming & Konsolen", "el": "Gaming & Κονσόλες", "en": "Gaming & Consoles", "es": "Videojuegos y consolas", "fa": "گیمینگ و کنسول", "fr": "Jeux vidéo et consoles", "he": "גיימינג וקונסולות", "hi": "गेमिंग और कंसोल", "it": "Gaming e console", "ja": "ゲーム・ゲーム機", "ko": "게임 & 콘솔", "pt-BR": "Games e consoles", "pt-PT": "Jogos e consolas", "ro": "Gaming și console", "ru": "Игры и консоли", "th": "เกมและเครื่องเกม", "tr": "Oyun ve Konsol", "uk": "Ігри та консолі", "zh-CN": "游戏与主机", "zh-SG": "游戏与主机"}'::jsonb, true),
  (gen_random_uuid(), 'beauty', 'Beauty & Personal Care', '💄', 4, '{"ar": "الجمال والعناية الشخصية", "bg": "Красота и лична грижа", "de": "Beauty & Körperpflege", "el": "Ομορφιά & Περιποίηση", "en": "Beauty & Personal Care", "es": "Belleza y cuidado personal", "fa": "زیبایی و مراقبت شخصی", "fr": "Beauté et soins", "he": "יופי וטיפוח", "hi": "सौंदर्य और व्यक्तिगत देखभाल", "it": "Bellezza e cura personale", "ja": "美容・パーソナルケア", "ko": "뷰티 & 퍼스널케어", "pt-BR": "Beleza e cuidados pessoais", "pt-PT": "Beleza e cuidados pessoais", "ro": "Frumusețe și îngrijire", "ru": "Красота и уход", "th": "ความงามและของใช้ส่วนตัว", "tr": "Güzellik ve Kişisel Bakım", "uk": "Краса та догляд", "zh-CN": "美妆与个护", "zh-SG": "美妆与个护"}'::jsonb, true),
  (gen_random_uuid(), 'fashion', 'Fashion & Clothing', '👗', 5, '{"ar": "الموضة والملابس", "bg": "Мода и облекло", "de": "Mode & Kleidung", "el": "Μόδα & Ρούχα", "en": "Fashion & Clothing", "es": "Moda y ropa", "fa": "مد و پوشاک", "fr": "Mode et vêtements", "he": "אופנה וביגוד", "hi": "फ़ैशन और कपड़े", "it": "Moda e abbigliamento", "ja": "ファッション・衣料", "ko": "패션 & 의류", "pt-BR": "Moda e roupas", "pt-PT": "Moda e vestuário", "ro": "Modă și îmbrăcăminte", "ru": "Мода и одежда", "th": "แฟชั่นและเสื้อผ้า", "tr": "Moda ve Giyim", "uk": "Мода та одяг", "zh-CN": "时尚与服饰", "zh-SG": "时尚与服饰"}'::jsonb, true),
  (gen_random_uuid(), 'watches-jewelry', 'Watches & Jewelry', '⌚', 6, '{"ar": "الساعات والمجوهرات", "bg": "Часовници и бижута", "de": "Uhren & Schmuck", "el": "Ρολόγια & Κοσμήματα", "en": "Watches & Jewelry", "es": "Relojes y joyería", "fa": "ساعت و جواهرات", "fr": "Montres et bijoux", "he": "שעונים ותכשיטים", "hi": "घड़ियाँ और आभूषण", "it": "Orologi e gioielli", "ja": "時計・ジュエリー", "ko": "시계 & 주얼리", "pt-BR": "Relógios e joias", "pt-PT": "Relógios e joias", "ro": "Ceasuri și bijuterii", "ru": "Часы и украшения", "th": "นาฬิกาและเครื่องประดับ", "tr": "Saat ve Mücevher", "uk": "Годинники та прикраси", "zh-CN": "腕表与珠宝", "zh-SG": "腕表与珠宝"}'::jsonb, true),
  (gen_random_uuid(), 'home-kitchen', 'Home & Kitchen', '🏠', 7, '{"ar": "المنزل والمطبخ", "bg": "Дом и кухня", "de": "Haus & Küche", "el": "Σπίτι & Κουζίνα", "en": "Home & Kitchen", "es": "Hogar y cocina", "fa": "خانه و آشپزخانه", "fr": "Maison et cuisine", "he": "בית ומטבח", "hi": "घर और रसोई", "it": "Casa e cucina", "ja": "ホーム・キッチン", "ko": "홈 & 주방", "pt-BR": "Casa e cozinha", "pt-PT": "Casa e cozinha", "ro": "Casă și bucătărie", "ru": "Дом и кухня", "th": "บ้านและครัว", "tr": "Ev ve Mutfak", "uk": "Дім та кухня", "zh-CN": "家居与厨房", "zh-SG": "家居与厨房"}'::jsonb, true),
  (gen_random_uuid(), 'sports', 'Sports & Outdoors', '⚽', 8, '{"ar": "الرياضة والأنشطة الخارجية", "bg": "Спорт и активен отдих", "de": "Sport & Outdoor", "el": "Αθλητικά & Outdoor", "en": "Sports & Outdoors", "es": "Deportes y aire libre", "fa": "ورزش و طبیعت‌گردی", "fr": "Sport et plein air", "he": "ספורט וטבע", "hi": "खेल और आउटडोर", "it": "Sport e outdoor", "ja": "スポーツ・アウトドア", "ko": "스포츠 & 아웃도어", "pt-BR": "Esportes e ar livre", "pt-PT": "Desporto e ar livre", "ro": "Sport și în aer liber", "ru": "Спорт и туризм", "th": "กีฬาและกิจกรรมกลางแจ้ง", "tr": "Spor ve Outdoor", "uk": "Спорт та відпочинок", "zh-CN": "运动与户外", "zh-SG": "运动与户外"}'::jsonb, true),
  (gen_random_uuid(), 'toys-hobbies', 'Toys & Hobbies', '🧸', 9, '{"ar": "الألعاب والهوايات", "bg": "Играчки и хобита", "de": "Spielzeug & Hobbys", "el": "Παιχνίδια & Χόμπι", "en": "Toys & Hobbies", "es": "Juguetes y aficiones", "fa": "اسباب‌بازی و سرگرمی", "fr": "Jouets et loisirs", "he": "צעצועים ותחביבים", "hi": "खिलौने और शौक", "it": "Giocattoli e hobby", "ja": "おもちゃ・ホビー", "ko": "장난감 & 취미", "pt-BR": "Brinquedos e hobbies", "pt-PT": "Brinquedos e passatempos", "ro": "Jucării și hobby-uri", "ru": "Игрушки и хобби", "th": "ของเล่นและงานอดิเรก", "tr": "Oyuncak ve Hobi", "uk": "Іграшки та хобі", "zh-CN": "玩具与爱好", "zh-SG": "玩具与爱好"}'::jsonb, true),
  (gen_random_uuid(), 'collectibles', 'Collectibles', '🏆', 10, '{"ar": "المقتنيات", "bg": "Колекционерски предмети", "de": "Sammlerstücke", "el": "Συλλεκτικά", "en": "Collectibles", "es": "Coleccionables", "fa": "اقلام کلکسیونی", "fr": "Objets de collection", "he": "פריטי אספנות", "hi": "संग्रहणीय वस्तुएँ", "it": "Da collezione", "ja": "コレクション品", "ko": "수집품", "pt-BR": "Colecionáveis", "pt-PT": "Colecionáveis", "ro": "Obiecte de colecție", "ru": "Коллекционное", "th": "ของสะสม", "tr": "Koleksiyon", "uk": "Колекційне", "zh-CN": "收藏品", "zh-SG": "收藏品"}'::jsonb, true),
  (gen_random_uuid(), 'books-media', 'Books & Media', '📖', 11, '{"ar": "الكتب والوسائط", "bg": "Книги и медии", "de": "Bücher & Medien", "el": "Βιβλία & Μέσα", "en": "Books & Media", "es": "Libros y medios", "fa": "کتاب و رسانه", "fr": "Livres et médias", "he": "ספרים ומדיה", "hi": "किताबें और मीडिया", "it": "Libri e media", "ja": "書籍・メディア", "ko": "도서 & 미디어", "pt-BR": "Livros e mídia", "pt-PT": "Livros e média", "ro": "Cărți și media", "ru": "Книги и медиа", "th": "หนังสือและสื่อ", "tr": "Kitap ve Medya", "uk": "Книги та медіа", "zh-CN": "图书与影音", "zh-SG": "图书与影音"}'::jsonb, true),
  (gen_random_uuid(), 'art-design', 'Art & Design', '🎨', 12, '{"ar": "الفن والتصميم", "bg": "Изкуство и дизайн", "de": "Kunst & Design", "el": "Τέχνη & Σχέδιο", "en": "Art & Design", "es": "Arte y diseño", "fa": "هنر و طراحی", "fr": "Art et design", "he": "אמנות ועיצוב", "hi": "कला और डिज़ाइन", "it": "Arte e design", "ja": "アート・デザイン", "ko": "예술 & 디자인", "pt-BR": "Arte e design", "pt-PT": "Arte e design", "ro": "Artă și design", "ru": "Искусство и дизайн", "th": "ศิลปะและการออกแบบ", "tr": "Sanat ve Tasarım", "uk": "Мистецтво та дизайн", "zh-CN": "艺术与设计", "zh-SG": "艺术与设计"}'::jsonb, true),
  (gen_random_uuid(), 'music', 'Music', '🎵', 13, '{"ar": "الموسيقى", "bg": "Музика", "de": "Musik", "el": "Μουσική", "en": "Music", "es": "Música", "fa": "موسیقی", "fr": "Musique", "he": "מוזיקה", "hi": "संगीत", "it": "Musica", "ja": "音楽", "ko": "음악", "pt-BR": "Música", "pt-PT": "Música", "ro": "Muzică", "ru": "Музыка", "th": "ดนตรี", "tr": "Müzik", "uk": "Музика", "zh-CN": "音乐", "zh-SG": "音乐"}'::jsonb, true),
  (gen_random_uuid(), 'travel', 'Travel', '✈️', 14, '{"ar": "السفر", "bg": "Пътувания", "de": "Reisen", "el": "Ταξίδια", "en": "Travel", "es": "Viajes", "fa": "سفر", "fr": "Voyages", "he": "נסיעות", "hi": "यात्रा", "it": "Viaggi", "ja": "旅行", "ko": "여행", "pt-BR": "Viagens", "pt-PT": "Viagens", "ro": "Călătorii", "ru": "Путешествия", "th": "ท่องเที่ยว", "tr": "Seyahat", "uk": "Подорожі", "zh-CN": "旅行", "zh-SG": "旅行"}'::jsonb, true),
  (gen_random_uuid(), 'food-drink', 'Food & Drink', '🍕', 15, '{"ar": "الطعام والشراب", "bg": "Храна и напитки", "de": "Essen & Trinken", "el": "Φαγητό & Ποτό", "en": "Food & Drink", "es": "Comida y bebida", "fa": "غذا و نوشیدنی", "fr": "Nourriture et boissons", "he": "אוכל ומשקאות", "hi": "खाना और पेय", "it": "Cibo e bevande", "ja": "フード・ドリンク", "ko": "음식 & 음료", "pt-BR": "Comida e bebida", "pt-PT": "Comida e bebida", "ro": "Mâncare și băutură", "ru": "Еда и напитки", "th": "อาหารและเครื่องดื่ม", "tr": "Yiyecek ve İçecek", "uk": "Їжа та напої", "zh-CN": "美食与饮品", "zh-SG": "美食与饮品"}'::jsonb, true),
  (gen_random_uuid(), 'education', 'Education', '📚', 16, '{"ar": "التعليم", "bg": "Образование", "de": "Bildung", "el": "Εκπαίδευση", "en": "Education", "es": "Educación", "fa": "آموزش", "fr": "Éducation", "he": "חינוך", "hi": "शिक्षा", "it": "Istruzione", "ja": "教育", "ko": "교육", "pt-BR": "Educação", "pt-PT": "Educação", "ro": "Educație", "ru": "Образование", "th": "การศึกษา", "tr": "Eğitim", "uk": "Освіта", "zh-CN": "教育", "zh-SG": "教育"}'::jsonb, true),
  (gen_random_uuid(), 'other', 'Other', '🎯', 99, '{"ar": "أخرى", "bg": "Друго", "de": "Sonstiges", "el": "Άλλο", "en": "Other", "es": "Otros", "fa": "سایر", "fr": "Autre", "he": "אחר", "hi": "अन्य", "it": "Altro", "ja": "その他", "ko": "기타", "pt-BR": "Outros", "pt-PT": "Outros", "ro": "Altele", "ru": "Другое", "th": "อื่น ๆ", "tr": "Diğer", "uk": "Інше", "zh-CN": "其他", "zh-SG": "其他"}'::jsonb, true)
ON CONFLICT (slug) DO UPDATE SET
  name       = EXCLUDED.name,
  icon       = EXCLUDED.icon,
  sort_order = EXCLUDED.sort_order,
  name_i18n  = EXCLUDED.name_i18n;

/* ═══════════════════════════ 3. prove it ═══════════════════════════ */
DO $$
DECLARE v_total int; v_bad int; v_slugless int;
BEGIN
  SELECT count(*) INTO v_total FROM public.lottery_categories;
  -- Every active category must carry all 22 locales, or a picker renders a blank label for someone.
  SELECT count(*) INTO v_bad FROM public.lottery_categories
   WHERE is_active AND (name_i18n IS NULL OR (SELECT count(*) FROM jsonb_object_keys(name_i18n)) <> 22);
  IF v_bad > 0 THEN RAISE EXCEPTION '% active categories are not fully translated', v_bad; END IF;
  SELECT count(*) INTO v_slugless FROM public.lottery_categories WHERE coalesce(slug,'') = '';
  IF v_slugless > 0 THEN RAISE EXCEPTION '% categories have no slug', v_slugless; END IF;
  RAISE NOTICE 'categories OK: % rows, all active ones translated into 22 locales', v_total;
END $$;
