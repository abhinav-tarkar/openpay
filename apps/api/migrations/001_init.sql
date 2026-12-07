-- OpenPay core schema.
-- Money is always BIGINT in the currency's smallest unit (paise / cents). No floats anywhere.

CREATE TYPE op_mode AS ENUM ('test', 'live');

-- ───────────────────────────── Merchants & credentials ─────────────────────────────
CREATE TABLE merchants (
  id                   TEXT PRIMARY KEY,
  name                 TEXT NOT NULL,
  email                TEXT NOT NULL UNIQUE,
  password_hash        TEXT NOT NULL,
  bank_account_number  TEXT NOT NULL,           -- simulated settlement account
  bank_ifsc            TEXT NOT NULL,
  created_at           TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE api_keys (
  id            TEXT PRIMARY KEY,               -- the public key_id, e.g. op_test_9A33XWu170gUtm
  merchant_id   TEXT NOT NULL REFERENCES merchants(id),
  mode          op_mode NOT NULL,
  secret_hash   TEXT NOT NULL,                  -- SHA-256 of the secret, used to authenticate
  secret_enc    TEXT NOT NULL,                  -- AES-256-GCM ciphertext, needed to compute HMAC signatures
  secret_last4  TEXT NOT NULL,
  status        TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'revoked')),
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  revoked_at    TIMESTAMPTZ
);
CREATE INDEX api_keys_merchant ON api_keys (merchant_id, mode);

-- ───────────────────────────── Orders & payments ─────────────────────────────
CREATE TABLE orders (
  id               TEXT PRIMARY KEY,
  merchant_id      TEXT NOT NULL REFERENCES merchants(id),
  mode             op_mode NOT NULL,
  amount           BIGINT NOT NULL CHECK (amount > 0),
  amount_paid      BIGINT NOT NULL DEFAULT 0 CHECK (amount_paid >= 0),
  currency         CHAR(3) NOT NULL,
  receipt          TEXT,
  status           TEXT NOT NULL DEFAULT 'created' CHECK (status IN ('created', 'attempted', 'paid')),
  payment_capture  BOOLEAN NOT NULL DEFAULT TRUE,
  notes            JSONB NOT NULL DEFAULT '{}',
  payment_link_id  TEXT,
  attempts         INT NOT NULL DEFAULT 0,
  created_at       TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX orders_merchant ON orders (merchant_id, mode, created_at DESC);
CREATE UNIQUE INDEX orders_receipt ON orders (merchant_id, mode, receipt) WHERE receipt IS NOT NULL;

CREATE TABLE payments (
  id                 TEXT PRIMARY KEY,
  order_id           TEXT NOT NULL REFERENCES orders(id),
  merchant_id        TEXT NOT NULL REFERENCES merchants(id),
  mode               op_mode NOT NULL,
  amount             BIGINT NOT NULL CHECK (amount > 0),
  currency           CHAR(3) NOT NULL,
  status             TEXT NOT NULL DEFAULT 'created'
                     CHECK (status IN ('created', 'authorized', 'captured', 'partially_refunded', 'refunded', 'failed')),
  method             TEXT NOT NULL CHECK (method IN ('upi', 'card', 'netbanking')),
  method_details     JSONB NOT NULL DEFAULT '{}',  -- never contains PAN or CVV
  email              TEXT,
  contact            TEXT,
  fee                BIGINT NOT NULL DEFAULT 0 CHECK (fee >= 0),
  tax                BIGINT NOT NULL DEFAULT 0 CHECK (tax >= 0),
  amount_refunded    BIGINT NOT NULL DEFAULT 0 CHECK (amount_refunded >= 0),
  rrn                TEXT,
  bank_reference     TEXT,
  error_code         TEXT,
  error_reason       TEXT,
  error_description  TEXT,
  checkout_token_hash TEXT,
  authorized_at      TIMESTAMPTZ,
  captured_at        TIMESTAMPTZ,
  failed_at          TIMESTAMPTZ,
  created_at         TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at         TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK (amount_refunded <= amount),
  CHECK (fee + tax <= amount)
);
CREATE INDEX payments_merchant ON payments (merchant_id, mode, created_at DESC);
CREATE INDEX payments_order ON payments (order_id);
CREATE INDEX payments_stale ON payments (created_at) WHERE status = 'created';

-- The state machine is enforced in application code AND here, so no code path
-- (or manual SQL) can make an illegal transition.
CREATE FUNCTION enforce_payment_transition() RETURNS trigger AS $$
BEGIN
  IF NEW.status IS DISTINCT FROM OLD.status AND NOT (
       (OLD.status = 'created'            AND NEW.status IN ('authorized', 'failed'))
    OR (OLD.status = 'authorized'         AND NEW.status = 'captured')
    OR (OLD.status = 'captured'           AND NEW.status IN ('partially_refunded', 'refunded'))
    OR (OLD.status = 'partially_refunded' AND NEW.status = 'refunded')
  ) THEN
    RAISE EXCEPTION 'illegal payment transition % -> %', OLD.status, NEW.status USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.amount IS DISTINCT FROM OLD.amount OR NEW.currency IS DISTINCT FROM OLD.currency THEN
    RAISE EXCEPTION 'payment amount and currency are immutable' USING ERRCODE = 'check_violation';
  END IF;
  NEW.updated_at := now();
  RETURN NEW;
END $$ LANGUAGE plpgsql;
CREATE TRIGGER payments_state_machine BEFORE UPDATE ON payments
  FOR EACH ROW EXECUTE FUNCTION enforce_payment_transition();

CREATE TABLE payment_events (
  id           BIGSERIAL PRIMARY KEY,
  payment_id   TEXT NOT NULL REFERENCES payments(id),
  from_status  TEXT,
  to_status    TEXT NOT NULL,
  note         TEXT,
  meta         JSONB NOT NULL DEFAULT '{}',
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX payment_events_payment ON payment_events (payment_id, id);

CREATE TABLE refunds (
  id           TEXT PRIMARY KEY,
  payment_id   TEXT NOT NULL REFERENCES payments(id),
  merchant_id  TEXT NOT NULL REFERENCES merchants(id),
  mode         op_mode NOT NULL,
  amount       BIGINT NOT NULL CHECK (amount > 0),
  currency     CHAR(3) NOT NULL,
  status       TEXT NOT NULL DEFAULT 'processed' CHECK (status IN ('processed')),
  notes        JSONB NOT NULL DEFAULT '{}',
  arn          TEXT,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX refunds_merchant ON refunds (merchant_id, mode, created_at DESC);
CREATE INDEX refunds_payment ON refunds (payment_id);

CREATE TABLE payment_links (
  id               TEXT PRIMARY KEY,
  merchant_id      TEXT NOT NULL REFERENCES merchants(id),
  mode             op_mode NOT NULL,
  amount           BIGINT NOT NULL CHECK (amount > 0),
  currency         CHAR(3) NOT NULL,
  description      TEXT NOT NULL,
  customer_name    TEXT,
  customer_email   TEXT,
  customer_contact TEXT,
  reference_id     TEXT,
  status           TEXT NOT NULL DEFAULT 'created' CHECK (status IN ('created', 'paid', 'cancelled')),
  expire_by        TIMESTAMPTZ,
  payment_id       TEXT,
  created_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  paid_at          TIMESTAMPTZ
);
CREATE INDEX payment_links_merchant ON payment_links (merchant_id, mode, created_at DESC);

-- ───────────────────────────── Double-entry ledger ─────────────────────────────
CREATE TABLE ledger_accounts (
  id           BIGSERIAL PRIMARY KEY,
  merchant_id  TEXT REFERENCES merchants(id),   -- NULL for platform-owned accounts
  mode         op_mode NOT NULL,
  code         TEXT NOT NULL,
  name         TEXT NOT NULL,
  type         TEXT NOT NULL CHECK (type IN ('asset', 'liability', 'revenue', 'expense', 'equity')),
  currency     CHAR(3) NOT NULL,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE NULLS NOT DISTINCT (merchant_id, mode, code, currency)
);

CREATE TABLE ledger_transactions (
  id            TEXT PRIMARY KEY,
  mode          op_mode NOT NULL,
  kind          TEXT NOT NULL CHECK (kind IN ('payment_capture', 'refund', 'settlement')),
  reference_id  TEXT NOT NULL,
  merchant_id   TEXT REFERENCES merchants(id),
  description   TEXT NOT NULL,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (kind, reference_id)                     -- a business event can be posted only once
);
CREATE INDEX ledger_tx_merchant ON ledger_transactions (merchant_id, mode, created_at DESC);

CREATE TABLE ledger_entries (
  id              BIGSERIAL PRIMARY KEY,
  transaction_id  TEXT NOT NULL REFERENCES ledger_transactions(id),
  account_id      BIGINT NOT NULL REFERENCES ledger_accounts(id),
  direction       TEXT NOT NULL CHECK (direction IN ('DEBIT', 'CREDIT')),
  amount          BIGINT NOT NULL CHECK (amount > 0),
  currency        CHAR(3) NOT NULL,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX ledger_entries_account ON ledger_entries (account_id, id);
CREATE INDEX ledger_entries_tx ON ledger_entries (transaction_id);

-- Append-only: no UPDATE, DELETE or TRUNCATE on journal tables, ever.
CREATE FUNCTION ledger_append_only() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'ledger tables are append-only (% on %)', TG_OP, TG_TABLE_NAME USING ERRCODE = 'insufficient_privilege';
END $$ LANGUAGE plpgsql;
CREATE TRIGGER ledger_entries_no_mutation BEFORE UPDATE OR DELETE ON ledger_entries
  FOR EACH ROW EXECUTE FUNCTION ledger_append_only();
CREATE TRIGGER ledger_entries_no_truncate BEFORE TRUNCATE ON ledger_entries
  FOR EACH STATEMENT EXECUTE FUNCTION ledger_append_only();
CREATE TRIGGER ledger_tx_no_mutation BEFORE UPDATE OR DELETE ON ledger_transactions
  FOR EACH ROW EXECUTE FUNCTION ledger_append_only();
CREATE TRIGGER ledger_tx_no_truncate BEFORE TRUNCATE ON ledger_transactions
  FOR EACH STATEMENT EXECUTE FUNCTION ledger_append_only();

-- Every journal transaction must balance (Σ debits = Σ credits, per currency, at least two legs).
-- Checked at COMMIT time so all legs can be inserted first.
CREATE FUNCTION ledger_check_balanced() RETURNS trigger AS $$
DECLARE
  imbalance BIGINT;
  legs INT;
BEGIN
  SELECT COALESCE(SUM(CASE direction WHEN 'DEBIT' THEN amount ELSE -amount END), 0), COUNT(*)
    INTO imbalance, legs
    FROM ledger_entries WHERE transaction_id = NEW.transaction_id;
  IF imbalance <> 0 OR legs < 2 THEN
    RAISE EXCEPTION 'unbalanced ledger transaction % (imbalance %, legs %)', NEW.transaction_id, imbalance, legs
      USING ERRCODE = 'check_violation';
  END IF;
  IF EXISTS (SELECT 1 FROM ledger_entries e JOIN ledger_accounts a ON a.id = e.account_id
             WHERE e.transaction_id = NEW.transaction_id AND (a.currency <> e.currency)) THEN
    RAISE EXCEPTION 'currency mismatch in ledger transaction %', NEW.transaction_id USING ERRCODE = 'check_violation';
  END IF;
  RETURN NULL;
END $$ LANGUAGE plpgsql;
CREATE CONSTRAINT TRIGGER ledger_entries_balanced AFTER INSERT ON ledger_entries
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION ledger_check_balanced();

-- Balances are always derived from the journal, never stored.
CREATE VIEW ledger_balances AS
SELECT a.id AS account_id, a.merchant_id, a.mode, a.code, a.name, a.type, a.currency,
       COALESCE(SUM(e.amount) FILTER (WHERE e.direction = 'DEBIT'), 0)  AS total_debits,
       COALESCE(SUM(e.amount) FILTER (WHERE e.direction = 'CREDIT'), 0) AS total_credits,
       CASE WHEN a.type IN ('asset', 'expense')
            THEN COALESCE(SUM(e.amount) FILTER (WHERE e.direction = 'DEBIT'), 0) - COALESCE(SUM(e.amount) FILTER (WHERE e.direction = 'CREDIT'), 0)
            ELSE COALESCE(SUM(e.amount) FILTER (WHERE e.direction = 'CREDIT'), 0) - COALESCE(SUM(e.amount) FILTER (WHERE e.direction = 'DEBIT'), 0)
       END AS balance
FROM ledger_accounts a
LEFT JOIN ledger_entries e ON e.account_id = a.id
GROUP BY a.id;

CREATE TABLE settlements (
  id                     TEXT PRIMARY KEY,
  merchant_id            TEXT NOT NULL REFERENCES merchants(id),
  mode                   op_mode NOT NULL,
  amount                 BIGINT NOT NULL CHECK (amount > 0),
  currency               CHAR(3) NOT NULL,
  type                   TEXT NOT NULL CHECK (type IN ('scheduled', 'on_demand')),
  status                 TEXT NOT NULL DEFAULT 'processed' CHECK (status IN ('processed')),
  utr                    TEXT NOT NULL,
  bank_account_number    TEXT NOT NULL,
  ledger_transaction_id  TEXT NOT NULL REFERENCES ledger_transactions(id),
  created_at             TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX settlements_merchant ON settlements (merchant_id, mode, created_at DESC);

-- ───────────────────────────── Webhooks (transactional outbox) ─────────────────────────────
CREATE TABLE webhook_endpoints (
  id           TEXT PRIMARY KEY,
  merchant_id  TEXT NOT NULL REFERENCES merchants(id),
  mode         op_mode NOT NULL,
  url          TEXT NOT NULL,
  secret_enc   TEXT NOT NULL,
  events       TEXT[] NOT NULL DEFAULT '{*}',
  active       BOOLEAN NOT NULL DEFAULT TRUE,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  secret_rotated_at TIMESTAMPTZ
);
CREATE INDEX webhook_endpoints_merchant ON webhook_endpoints (merchant_id, mode);

CREATE TABLE webhook_events (
  id           TEXT PRIMARY KEY,
  merchant_id  TEXT NOT NULL REFERENCES merchants(id),
  mode         op_mode NOT NULL,
  event        TEXT NOT NULL,
  payload      JSONB NOT NULL,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX webhook_events_merchant ON webhook_events (merchant_id, mode, created_at DESC);

CREATE TABLE webhook_deliveries (
  id                  TEXT PRIMARY KEY,
  event_id            TEXT NOT NULL REFERENCES webhook_events(id),
  endpoint_id         TEXT NOT NULL REFERENCES webhook_endpoints(id),
  merchant_id         TEXT NOT NULL REFERENCES merchants(id),
  mode                op_mode NOT NULL,
  status              TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'delivered', 'failed')),
  attempts            INT NOT NULL DEFAULT 0,
  last_response_code  INT,
  last_error          TEXT,
  next_retry_at       TIMESTAMPTZ,
  delivered_at        TIMESTAMPTZ,
  created_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at          TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX webhook_deliveries_merchant ON webhook_deliveries (merchant_id, mode, created_at DESC);
CREATE INDEX webhook_deliveries_pending ON webhook_deliveries (created_at) WHERE status = 'pending';

CREATE TABLE webhook_attempts (
  id             BIGSERIAL PRIMARY KEY,
  delivery_id    TEXT NOT NULL REFERENCES webhook_deliveries(id),
  attempt_no     INT NOT NULL,
  trigger        TEXT NOT NULL DEFAULT 'auto' CHECK (trigger IN ('auto', 'manual')),
  response_code  INT,
  response_body  TEXT,
  error          TEXT,
  duration_ms    INT NOT NULL,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX webhook_attempts_delivery ON webhook_attempts (delivery_id, id);
