-- RestroOS migration 004: reservations, waitlist and delivery operations.

CREATE TABLE IF NOT EXISTS delivery_partners (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  restaurant_id uuid NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE,
  name text NOT NULL,
  phone text,
  partner_type text NOT NULL DEFAULT 'in_house' CHECK (partner_type IN ('in_house','external')),
  external_ref text,
  active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS reservations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  restaurant_id uuid NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE,
  branch_id uuid NOT NULL REFERENCES branches(id) ON DELETE CASCADE,
  customer_id uuid REFERENCES customers(id) ON DELETE SET NULL,
  name text NOT NULL,
  phone text NOT NULL,
  guests integer NOT NULL CHECK (guests > 0),
  reserved_at timestamptz NOT NULL,
  duration_minutes integer NOT NULL DEFAULT 90,
  status text NOT NULL DEFAULT 'confirmed' CHECK (status IN ('confirmed','seated','completed','cancelled','no_show')),
  table_id uuid REFERENCES tables(id) ON DELETE SET NULL,
  notes text,
  source text NOT NULL DEFAULT 'online',
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS waitlists (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  restaurant_id uuid NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE,
  branch_id uuid NOT NULL REFERENCES branches(id) ON DELETE CASCADE,
  name text NOT NULL,
  phone text NOT NULL,
  guests integer NOT NULL CHECK (guests > 0),
  status text NOT NULL DEFAULT 'waiting' CHECK (status IN ('waiting','notified','seated','cancelled')),
  estimated_minutes integer,
  notified_at timestamptz,
  seated_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS deliveries (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  restaurant_id uuid NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE,
  branch_id uuid NOT NULL REFERENCES branches(id) ON DELETE CASCADE,
  order_id uuid NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  customer_name text,
  phone text NOT NULL,
  address jsonb NOT NULL DEFAULT '{}'::jsonb,
  landmark text,
  delivery_charge integer NOT NULL DEFAULT 0,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','assigned','picked_up','on_the_way','delivered','cancelled')),
  partner_id uuid REFERENCES delivery_partners(id) ON DELETE SET NULL,
  tracking_token text UNIQUE NOT NULL DEFAULT gen_random_uuid()::text,
  assigned_at timestamptz,
  picked_at timestamptz,
  delivered_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_reservations_branch_time ON reservations(branch_id, reserved_at);
CREATE INDEX IF NOT EXISTS idx_waitlists_branch_status ON waitlists(branch_id, status);
CREATE INDEX IF NOT EXISTS idx_deliveries_branch_status ON deliveries(branch_id, status);
