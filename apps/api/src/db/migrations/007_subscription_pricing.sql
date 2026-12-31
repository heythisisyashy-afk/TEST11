-- RestroOS migration 007: per-restaurant subscription pricing + immutable pricing history.
-- A subscription may carry a custom per-restaurant price (amount_minor). NULL means
-- "charge the plan catalogue price" (plans.price_monthly / price_yearly by billing_cycle).

ALTER TABLE subscriptions ADD COLUMN IF NOT EXISTS amount_minor integer;
ALTER TABLE subscriptions ADD COLUMN IF NOT EXISTS billing_cycle text NOT NULL DEFAULT 'monthly'
  CHECK (billing_cycle IN ('monthly', 'yearly'));
ALTER TABLE subscriptions ADD COLUMN IF NOT EXISTS currency text NOT NULL DEFAULT 'INR';
ALTER TABLE subscriptions ADD COLUMN IF NOT EXISTS updated_by uuid REFERENCES users(id) ON DELETE SET NULL;
ALTER TABLE subscriptions ADD COLUMN IF NOT EXISTS updated_at timestamptz NOT NULL DEFAULT now();

CREATE TABLE IF NOT EXISTS subscription_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  restaurant_id uuid NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE,
  subscription_id uuid REFERENCES subscriptions(id) ON DELETE CASCADE,
  action text NOT NULL DEFAULT 'pricing_updated',
  old_plan_name text,
  new_plan_name text,
  old_amount_minor integer,
  new_amount_minor integer,
  old_billing_cycle text,
  new_billing_cycle text,
  old_status text,
  new_status text,
  note text,
  changed_by uuid REFERENCES users(id) ON DELETE SET NULL,
  changed_by_email text,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_subscription_events_restaurant
  ON subscription_events(restaurant_id, created_at DESC);
