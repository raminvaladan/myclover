-- MY CLOVER — Support ticketing subsystem (Phase 2: data foundation).
--
-- A first-class helpdesk: users open tickets (with attachments), admins triage them in a
-- queue, assign themselves (visible to every other admin), set priority/status, reply, and
-- leave HIDDEN internal notes for one another. Five tables + one private storage bucket.
--
-- Access model (mirrors the rest of the platform):
--   • Writes happen with the SERVICE ROLE — the .NET backend (direct Npgsql, bypasses RLS)
--     for user actions, and the admin webapp (service-role Supabase client) for triage.
--   • The only RLS-gated access is the BROWSER reading rows: a user sees ONLY their own
--     tickets/messages/attachments; an admin (users.role = 'admin') sees everything.
--   • support_internal_notes is ADMIN-READ-ONLY — there is no user policy at all, so the
--     hidden notes can never leak to the ticket owner.
--
-- Dual priority: `user_priority` is what the reporter picks; `priority` is the admin's triage
-- priority and is what the queue sorts on. Category names/descriptions are localized in-DB
-- (JSONB locale→text) so admin-created categories work in every language, not just the seeds.
--
-- Attachments live in the PRIVATE bucket `support-attachments` (public = false): the raw files
-- are reachable ONLY through short-lived signed URLs minted server-side after an auth check
-- (built in Phase 3). The rows below are just metadata for rendering the thread.
--
-- Idempotent. Applied to the remote project via the Supabase MCP; tracked here for git parity.
-- See .lotto_context.md — Support ticketing initiative.

/* ═════════════════════════ support_categories ═════════════════════════ */

CREATE TABLE IF NOT EXISTS public.support_categories (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  slug             text NOT NULL UNIQUE,                       -- stable key (wallet | lotteries | creators | …)
  name_i18n        jsonb NOT NULL DEFAULT '{}'::jsonb,         -- { "en": "…", "fa": "…", … }; UI falls back to en → slug
  description_i18n jsonb NOT NULL DEFAULT '{}'::jsonb,
  icon             text,                                       -- optional emoji / icon key
  sort_order       integer NOT NULL DEFAULT 0,
  is_active        boolean NOT NULL DEFAULT true,
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now()
);

COMMENT ON TABLE public.support_categories IS
  'MY CLOVER support categories. name_i18n/description_i18n are locale→text maps so admin-created categories are localizable. Writes service_role; authenticated read only the active ones.';

CREATE INDEX IF NOT EXISTS idx_support_categories_active
  ON public.support_categories (is_active, sort_order);

CREATE OR REPLACE FUNCTION public.touch_support_categories_updated_at()
RETURNS trigger LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN NEW.updated_at := now(); RETURN NEW; END; $$;
DROP TRIGGER IF EXISTS trg_support_categories_touch ON public.support_categories;
CREATE TRIGGER trg_support_categories_touch
  BEFORE UPDATE ON public.support_categories
  FOR EACH ROW EXECUTE FUNCTION public.touch_support_categories_updated_at();

ALTER TABLE public.support_categories ENABLE ROW LEVEL SECURITY;
GRANT SELECT ON public.support_categories TO authenticated;
GRANT ALL    ON public.support_categories TO service_role;

DROP POLICY IF EXISTS support_categories_read ON public.support_categories;
CREATE POLICY support_categories_read ON public.support_categories
  FOR SELECT TO authenticated
  USING (is_active = true);

/* ══════════════════════════ support_tickets ══════════════════════════ */

-- human-friendly reference number, independent of the uuid PK
CREATE SEQUENCE IF NOT EXISTS public.support_ticket_number_seq AS bigint START WITH 1001 INCREMENT BY 1;

CREATE TABLE IF NOT EXISTS public.support_tickets (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  ticket_number     bigint NOT NULL DEFAULT nextval('public.support_ticket_number_seq'),
  user_id           uuid NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  category_id       uuid REFERENCES public.support_categories(id) ON DELETE SET NULL,
  subject           text NOT NULL,
  status            text NOT NULL DEFAULT 'open'
                      CHECK (status IN ('open','in_progress','waiting_user','resolved','closed')),
  user_priority     text NOT NULL DEFAULT 'normal'            -- reporter's requested priority
                      CHECK (user_priority IN ('low','normal','high','urgent')),
  priority          text NOT NULL DEFAULT 'normal'            -- admin triage priority (queue authority)
                      CHECK (priority IN ('low','normal','high','urgent')),
  assigned_to       uuid REFERENCES public.users(id) ON DELETE SET NULL,   -- handling admin (visible to all admins)
  assigned_at       timestamptz,
  last_message_at   timestamptz NOT NULL DEFAULT now(),
  last_message_by   text CHECK (last_message_by IN ('user','admin')),
  first_response_at timestamptz,                              -- first admin reply (SLA metric)
  resolved_at       timestamptz,
  closed_at         timestamptz,
  meta              jsonb NOT NULL DEFAULT '{}'::jsonb,       -- future: related lottery/network, etc.
  created_at        timestamptz NOT NULL DEFAULT now(),
  updated_at        timestamptz NOT NULL DEFAULT now()
);

COMMENT ON TABLE public.support_tickets IS
  'MY CLOVER support tickets. Dual priority (user_priority vs admin priority). assigned_to = handling admin. Writes service_role; user reads own (RLS), admin reads all.';

CREATE UNIQUE INDEX IF NOT EXISTS uq_support_tickets_number   ON public.support_tickets (ticket_number);
CREATE INDEX        IF NOT EXISTS idx_support_tickets_user    ON public.support_tickets (user_id, created_at DESC);
CREATE INDEX        IF NOT EXISTS idx_support_tickets_queue   ON public.support_tickets (status, last_message_at DESC);
CREATE INDEX        IF NOT EXISTS idx_support_tickets_cat     ON public.support_tickets (category_id);
CREATE INDEX        IF NOT EXISTS idx_support_tickets_assigned ON public.support_tickets (assigned_to) WHERE assigned_to IS NOT NULL;

CREATE OR REPLACE FUNCTION public.touch_support_tickets_updated_at()
RETURNS trigger LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN NEW.updated_at := now(); RETURN NEW; END; $$;
DROP TRIGGER IF EXISTS trg_support_tickets_touch ON public.support_tickets;
CREATE TRIGGER trg_support_tickets_touch
  BEFORE UPDATE ON public.support_tickets
  FOR EACH ROW EXECUTE FUNCTION public.touch_support_tickets_updated_at();

ALTER TABLE public.support_tickets ENABLE ROW LEVEL SECURITY;
GRANT SELECT ON public.support_tickets TO authenticated;
GRANT ALL    ON public.support_tickets TO service_role;
GRANT USAGE, SELECT ON SEQUENCE public.support_ticket_number_seq TO service_role;

DROP POLICY IF EXISTS support_tickets_self_read  ON public.support_tickets;
CREATE POLICY support_tickets_self_read ON public.support_tickets
  FOR SELECT TO authenticated
  USING (user_id = auth.uid());

DROP POLICY IF EXISTS support_tickets_admin_read ON public.support_tickets;
CREATE POLICY support_tickets_admin_read ON public.support_tickets
  FOR SELECT TO authenticated
  USING (EXISTS (SELECT 1 FROM public.users u WHERE u.id = auth.uid() AND u.role = 'admin'));

/* ══════════════════════════ support_messages ═════════════════════════ */
-- Public conversation thread (visible to the ticket owner AND admins).

CREATE TABLE IF NOT EXISTS public.support_messages (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  ticket_id    uuid NOT NULL REFERENCES public.support_tickets(id) ON DELETE CASCADE,
  author_id    uuid REFERENCES public.users(id) ON DELETE SET NULL,
  author_role  text NOT NULL CHECK (author_role IN ('user','admin')),
  body         text NOT NULL DEFAULT '',                     -- may be empty for an attachment-only message
  created_at   timestamptz NOT NULL DEFAULT now()
);

COMMENT ON TABLE public.support_messages IS
  'MY CLOVER support public messages (user ↔ admin). Writes service_role; user reads messages on their own ticket (RLS), admin reads all.';

CREATE INDEX IF NOT EXISTS idx_support_messages_ticket ON public.support_messages (ticket_id, created_at);
CREATE INDEX IF NOT EXISTS idx_support_messages_author ON public.support_messages (author_id);

ALTER TABLE public.support_messages ENABLE ROW LEVEL SECURITY;
GRANT SELECT ON public.support_messages TO authenticated;
GRANT ALL    ON public.support_messages TO service_role;

DROP POLICY IF EXISTS support_messages_self_read  ON public.support_messages;
CREATE POLICY support_messages_self_read ON public.support_messages
  FOR SELECT TO authenticated
  USING (EXISTS (SELECT 1 FROM public.support_tickets t WHERE t.id = ticket_id AND t.user_id = auth.uid()));

DROP POLICY IF EXISTS support_messages_admin_read ON public.support_messages;
CREATE POLICY support_messages_admin_read ON public.support_messages
  FOR SELECT TO authenticated
  USING (EXISTS (SELECT 1 FROM public.users u WHERE u.id = auth.uid() AND u.role = 'admin'));

/* ═══════════════════════ support_internal_notes ══════════════════════ */
-- HIDDEN admin-to-admin notes on a ticket. ADMIN-READ-ONLY: no user policy exists,
-- so these can never be read by the ticket owner.

CREATE TABLE IF NOT EXISTS public.support_internal_notes (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  ticket_id   uuid NOT NULL REFERENCES public.support_tickets(id) ON DELETE CASCADE,
  author_id   uuid REFERENCES public.users(id) ON DELETE SET NULL,
  body        text NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now()
);

COMMENT ON TABLE public.support_internal_notes IS
  'MY CLOVER hidden admin-only notes on a support ticket. Writes service_role; ONLY admins can read (no user RLS policy). Never exposed to the ticket owner.';

CREATE INDEX IF NOT EXISTS idx_support_notes_ticket ON public.support_internal_notes (ticket_id, created_at);
CREATE INDEX IF NOT EXISTS idx_support_notes_author ON public.support_internal_notes (author_id);

ALTER TABLE public.support_internal_notes ENABLE ROW LEVEL SECURITY;
GRANT SELECT ON public.support_internal_notes TO authenticated;
GRANT ALL    ON public.support_internal_notes TO service_role;

DROP POLICY IF EXISTS support_internal_notes_admin_read ON public.support_internal_notes;
CREATE POLICY support_internal_notes_admin_read ON public.support_internal_notes
  FOR SELECT TO authenticated
  USING (EXISTS (SELECT 1 FROM public.users u WHERE u.id = auth.uid() AND u.role = 'admin'));

/* ════════════════════════ support_attachments ════════════════════════ */
-- File metadata. The blob lives in the PRIVATE `support-attachments` bucket and is served
-- only via server-minted signed URLs. Exactly one of message_id / note_id is set: an
-- attachment belongs to a public message OR a hidden internal note.

CREATE TABLE IF NOT EXISTS public.support_attachments (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  ticket_id    uuid NOT NULL REFERENCES public.support_tickets(id) ON DELETE CASCADE,
  message_id   uuid REFERENCES public.support_messages(id) ON DELETE CASCADE,
  note_id      uuid REFERENCES public.support_internal_notes(id) ON DELETE CASCADE,
  uploaded_by  uuid REFERENCES public.users(id) ON DELETE SET NULL,
  storage_path text NOT NULL,                                -- object key in the private bucket: {ticket_id}/{uuid}.ext
  file_name    text NOT NULL,                                -- original filename (display / download)
  mime_type    text NOT NULL,
  size_bytes   bigint NOT NULL DEFAULT 0,
  kind         text NOT NULL DEFAULT 'file'
                 CHECK (kind IN ('image','video','document','file')),
  created_at   timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT support_attachments_one_parent CHECK (num_nonnulls(message_id, note_id) = 1)
);

COMMENT ON TABLE public.support_attachments IS
  'MY CLOVER support attachment metadata (blob in the private support-attachments bucket, served via signed URLs). Attached to a public message OR a hidden note. User reads only public attachments on their own ticket; admin reads all.';

CREATE INDEX IF NOT EXISTS idx_support_attach_ticket  ON public.support_attachments (ticket_id, created_at);
CREATE INDEX IF NOT EXISTS idx_support_attach_message ON public.support_attachments (message_id);
CREATE INDEX IF NOT EXISTS idx_support_attach_note    ON public.support_attachments (note_id);
CREATE INDEX IF NOT EXISTS idx_support_attach_by      ON public.support_attachments (uploaded_by);

ALTER TABLE public.support_attachments ENABLE ROW LEVEL SECURITY;
GRANT SELECT ON public.support_attachments TO authenticated;
GRANT ALL    ON public.support_attachments TO service_role;

-- user sees ONLY attachments on public messages of their own ticket (never note attachments)
DROP POLICY IF EXISTS support_attachments_self_read ON public.support_attachments;
CREATE POLICY support_attachments_self_read ON public.support_attachments
  FOR SELECT TO authenticated
  USING (
    note_id IS NULL
    AND EXISTS (SELECT 1 FROM public.support_tickets t WHERE t.id = ticket_id AND t.user_id = auth.uid())
  );

DROP POLICY IF EXISTS support_attachments_admin_read ON public.support_attachments;
CREATE POLICY support_attachments_admin_read ON public.support_attachments
  FOR SELECT TO authenticated
  USING (EXISTS (SELECT 1 FROM public.users u WHERE u.id = auth.uid() AND u.role = 'admin'));

/* ═══════════════════════════ storage bucket ══════════════════════════ */
-- PRIVATE bucket: files are reachable only via server-minted signed URLs (owner + admin),
-- never publicly. 50 MB cap (Supabase enforces min(bucket, project-global=50MB)).

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values (
  'support-attachments',
  'support-attachments',
  false,
  52428800, -- 50 MB
  array[
    'image/png','image/jpeg','image/jpg','image/webp','image/gif',
    'video/mp4','video/quicktime','video/webm',
    'application/pdf',
    'application/msword',
    'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    'application/vnd.ms-excel',
    'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    'text/csv','application/csv','text/plain'
  ]
)
on conflict (id) do update
  set public             = excluded.public,
      file_size_limit    = excluded.file_size_limit,
      allowed_mime_types = excluded.allowed_mime_types;

/* ════════════════════════════ seed categories ════════════════════════ */
-- The three launch categories, localized in all 22 shipped locales. Idempotent by slug;
-- re-running refreshes names/descriptions/order but preserves is_active toggled by admins.

insert into public.support_categories (slug, name_i18n, description_i18n, icon, sort_order) values
(
  'wallet',
  '{"en":"Wallet & Payments","fa":"کیف پول و پرداخت‌ها","ar":"المحفظة والمدفوعات","he":"ארנק ותשלומים","de":"Wallet & Zahlungen","fr":"Portefeuille et paiements","it":"Portafoglio e pagamenti","ro":"Portofel și plăți","tr":"Cüzdan ve Ödemeler","es":"Monedero y pagos","pt-BR":"Carteira e pagamentos","pt-PT":"Carteira e pagamentos","ru":"Кошелёк и платежи","uk":"Гаманець і платежі","bg":"Портфейл и плащания","el":"Πορτοφόλι & Πληρωμές","zh-CN":"钱包与支付","zh-SG":"钱包与支付","ja":"ウォレットと支払い","ko":"지갑 및 결제","th":"กระเป๋าเงินและการชำระเงิน","hi":"वॉलेट और भुगतान"}'::jsonb,
  '{"en":"Deposits, withdrawals, balances, and on-chain transactions.","fa":"واریز، برداشت، موجودی و تراکنش‌های زنجیره‌ای","ar":"عمليات الإيداع والسحب والأرصدة والمعاملات على البلوكشين","he":"הפקדות, משיכות, יתרות ועסקאות On-Chain","de":"Einzahlungen, Auszahlungen, Guthaben und On-Chain-Transaktionen","fr":"Dépôts, retraits, soldes et transactions on-chain","it":"Depositi, prelievi, saldi e transazioni on-chain","ro":"Depuneri, retrageri, solduri și tranzacții on-chain","tr":"Para yatırma, çekme, bakiye ve zincir üstü işlemler","es":"Depósitos, retiros, saldos y transacciones on-chain","pt-BR":"Depósitos, saques, saldos e transações on-chain","pt-PT":"Depósitos, levantamentos, saldos e transações on-chain","ru":"Пополнения, выводы, балансы и транзакции в блокчейне","uk":"Поповнення, виведення, баланси та транзакції в блокчейні","bg":"Депозити, тегления, салда и транзакции в блокчейн","el":"Καταθέσεις, αναλήψεις, υπόλοιπα και συναλλαγές on-chain","zh-CN":"充值、提现、余额和链上交易","zh-SG":"充值、提现、余额和链上交易","ja":"入金・出金・残高・オンチェーン取引","ko":"입금, 출금, 잔액 및 온체인 거래","th":"การฝาก ถอน ยอดคงเหลือ และธุรกรรมออนเชน","hi":"जमा, निकासी, बैलेंस और ऑन-चेन लेनदेन"}'::jsonb,
  '👛', 1
),
(
  'lotteries',
  '{"en":"Lotteries & Participation","fa":"لاتاری‌ها و مشارکت","ar":"اليانصيب والمشاركة","he":"הגרלות והשתתפות","de":"Lotterien & Teilnahme","fr":"Loteries et participation","it":"Lotterie e partecipazione","ro":"Loterii și participare","tr":"Çekilişler ve Katılım","es":"Loterías y participación","pt-BR":"Loterias e participação","pt-PT":"Lotarias e participação","ru":"Лотереи и участие","uk":"Лотереї та участь","bg":"Лотарии и участие","el":"Λαχεία & Συμμετοχή","zh-CN":"抽奖与参与","zh-SG":"抽奖与参与","ja":"抽選と参加","ko":"복권 및 참여","th":"ลอตเตอรีและการเข้าร่วม","hi":"लॉटरी और भागीदारी"}'::jsonb,
  '{"en":"Buying tickets, joining lotteries, draws, and prizes.","fa":"خرید بلیت، شرکت در لاتاری، قرعه‌کشی و جوایز","ar":"شراء التذاكر والمشاركة في اليانصيب والسحوبات والجوائز","he":"רכישת כרטיסים, השתתפות בהגרלות, הגרלות ופרסים","de":"Tickets kaufen, an Lotterien teilnehmen, Ziehungen und Preise","fr":"Achat de billets, participation aux loteries, tirages et lots","it":"Acquisto di biglietti, partecipazione alle lotterie, estrazioni e premi","ro":"Cumpărarea biletelor, participarea la loterii, extrageri și premii","tr":"Bilet satın alma, çekilişlere katılma, çekilişler ve ödüller","es":"Compra de boletos, participación en loterías, sorteos y premios","pt-BR":"Compra de bilhetes, participação em loterias, sorteios e prêmios","pt-PT":"Compra de bilhetes, participação em lotarias, sorteios e prémios","ru":"Покупка билетов, участие в лотереях, розыгрыши и призы","uk":"Купівля квитків, участь у лотереях, розіграші та призи","bg":"Купуване на билети, участие в лотарии, тегления и награди","el":"Αγορά εισιτηρίων, συμμετοχή σε λαχεία, κληρώσεις και έπαθλα","zh-CN":"购买彩票、参与抽奖、开奖和奖品","zh-SG":"购买彩票、参与抽奖、开奖和奖品","ja":"チケットの購入、抽選への参加、抽選、賞品","ko":"티켓 구매, 복권 참여, 추첨 및 상품","th":"การซื้อตั๋ว การเข้าร่วมลอตเตอรี การจับรางวัล และรางวัล","hi":"टिकट खरीदना, लॉटरी में शामिल होना, ड्रॉ और पुरस्कार"}'::jsonb,
  '🎟️', 2
),
(
  'creators',
  '{"en":"Invitations & Creators","fa":"دعوت‌نامه‌ها و کریتورها","ar":"الدعوات والمنشئون","he":"הזמנות ויוצרים","de":"Einladungen & Creator","fr":"Invitations et créateurs","it":"Inviti e creator","ro":"Invitații și creatori","tr":"Davetler ve İçerik Üreticiler","es":"Invitaciones y creadores","pt-BR":"Convites e criadores","pt-PT":"Convites e criadores","ru":"Приглашения и креаторы","uk":"Запрошення та креатори","bg":"Покани и създатели","el":"Προσκλήσεις & Δημιουργοί","zh-CN":"邀请与创作者","zh-SG":"邀请与创作者","ja":"招待とクリエイター","ko":"초대 및 크리에이터","th":"คำเชิญและครีเอเตอร์","hi":"आमंत्रण और क्रिएटर"}'::jsonb,
  '{"en":"Creator access, invitations, and hosting lotteries.","fa":"دسترسی کریتور، دعوت‌نامه‌ها و میزبانی لاتاری","ar":"صلاحية المنشئ والدعوات واستضافة اليانصيب","he":"גישת יוצר, הזמנות ואירוח הגרלות","de":"Creator-Zugang, Einladungen und das Veranstalten von Lotterien","fr":"Accès créateur, invitations et organisation de loteries","it":"Accesso creator, inviti e organizzazione di lotterie","ro":"Acces de creator, invitații și găzduirea loteriilor","tr":"İçerik üretici erişimi, davetler ve çekiliş düzenleme","es":"Acceso de creador, invitaciones y organización de loterías","pt-BR":"Acesso de criador, convites e criação de loterias","pt-PT":"Acesso de criador, convites e organização de lotarias","ru":"Доступ креатора, приглашения и проведение лотерей","uk":"Доступ креатора, запрошення та проведення лотерей","bg":"Достъп на създател, покани и организиране на лотарии","el":"Πρόσβαση δημιουργού, προσκλήσεις και διοργάνωση λαχείων","zh-CN":"创作者权限、邀请和举办抽奖","zh-SG":"创作者权限、邀请和举办抽奖","ja":"クリエイター権限、招待、抽選の開催","ko":"크리에이터 액세스, 초대, 복권 개최","th":"สิทธิ์ครีเอเตอร์ คำเชิญ และการจัดลอตเตอรี","hi":"क्रिएटर एक्सेस, आमंत्रण और लॉटरी होस्ट करना"}'::jsonb,
  '✉️', 3
)
on conflict (slug) do update
  set name_i18n        = excluded.name_i18n,
      description_i18n = excluded.description_i18n,
      icon             = excluded.icon,
      sort_order       = excluded.sort_order;

/* ═══════════════════════════════ realtime ════════════════════════════ */
-- Stream tickets + messages + internal notes so the admin queue badge and the live ticket
-- thread update without polling. Guarded so the migration stays idempotent.

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_publication_tables WHERE pubname='supabase_realtime' AND schemaname='public' AND tablename='support_tickets') THEN
    ALTER PUBLICATION supabase_realtime ADD TABLE public.support_tickets;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_publication_tables WHERE pubname='supabase_realtime' AND schemaname='public' AND tablename='support_messages') THEN
    ALTER PUBLICATION supabase_realtime ADD TABLE public.support_messages;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_publication_tables WHERE pubname='supabase_realtime' AND schemaname='public' AND tablename='support_internal_notes') THEN
    ALTER PUBLICATION supabase_realtime ADD TABLE public.support_internal_notes;
  END IF;
END $$;
