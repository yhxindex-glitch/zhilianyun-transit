CREATE TABLE IF NOT EXISTS workspace (
    scenario TEXT PRIMARY KEY, sim_hour DOUBLE PRECISION NOT NULL, speed DOUBLE PRECISION NOT NULL,
    metadata TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS active_workspace (
    singleton INTEGER PRIMARY KEY CHECK(singleton=1), scenario TEXT NOT NULL REFERENCES workspace(scenario),
    rev INTEGER NOT NULL CHECK(rev>=0)
);
CREATE TABLE IF NOT EXISTS clients (
    scenario TEXT NOT NULL REFERENCES workspace(scenario), id TEXT NOT NULL, seq INTEGER NOT NULL,
    name TEXT NOT NULL, body TEXT NOT NULL,
    PRIMARY KEY(scenario,id), UNIQUE(scenario,name)
);
CREATE TABLE IF NOT EXISTS orders (
    scenario TEXT NOT NULL REFERENCES workspace(scenario), id TEXT NOT NULL, seq INTEGER NOT NULL,
    origin TEXT NOT NULL, destination TEXT NOT NULL, customer TEXT NOT NULL,
    boxes INTEGER NOT NULL CHECK(boxes>0), deadline INTEGER NOT NULL CHECK(deadline>0), body TEXT NOT NULL,
    PRIMARY KEY(scenario,id), FOREIGN KEY(scenario,customer) REFERENCES clients(scenario,name)
);
CREATE TABLE IF NOT EXISTS resources (
    scenario TEXT NOT NULL REFERENCES workspace(scenario), id TEXT NOT NULL, seq INTEGER NOT NULL,
    origin TEXT NOT NULL, destination TEXT NOT NULL, mode TEXT NOT NULL, capacity INTEGER NOT NULL,
    price INTEGER NOT NULL CHECK(price>=0), body TEXT NOT NULL, PRIMARY KEY(scenario,id)
);
CREATE TABLE IF NOT EXISTS events (
    scenario TEXT NOT NULL REFERENCES workspace(scenario), id TEXT NOT NULL, seq INTEGER NOT NULL,
    event_type TEXT NOT NULL, target TEXT NOT NULL, start_hour DOUBLE PRECISION NOT NULL,
    status TEXT NOT NULL, body TEXT NOT NULL, PRIMARY KEY(scenario,id)
);
CREATE TABLE IF NOT EXISTS plans (
    scenario TEXT NOT NULL REFERENCES workspace(scenario), id TEXT NOT NULL, phase TEXT NOT NULL,
    total DOUBLE PRECISION NOT NULL, body TEXT NOT NULL,
    PRIMARY KEY(scenario,id), UNIQUE(scenario,phase)
);
CREATE TABLE IF NOT EXISTS allocations (
    scenario TEXT NOT NULL, plan_id TEXT NOT NULL, order_id TEXT NOT NULL, part_no INTEGER NOT NULL,
    position INTEGER NOT NULL, service_id TEXT NOT NULL, boxes INTEGER NOT NULL CHECK(boxes>0),
    start_hour DOUBLE PRECISION NOT NULL, end_hour DOUBLE PRECISION NOT NULL,
    PRIMARY KEY(scenario,plan_id,part_no,position),
    FOREIGN KEY(scenario,plan_id) REFERENCES plans(scenario,id) ON DELETE CASCADE,
    FOREIGN KEY(scenario,order_id) REFERENCES orders(scenario,id),
    FOREIGN KEY(scenario,service_id) REFERENCES resources(scenario,id)
);
CREATE TABLE IF NOT EXISTS revisions (
    rev INTEGER PRIMARY KEY, scenario TEXT NOT NULL, sim_hour DOUBLE PRECISION NOT NULL,
    action TEXT NOT NULL, description TEXT NOT NULL, created_at TEXT NOT NULL,
    snapshot BYTEA NOT NULL
);
CREATE TABLE IF NOT EXISTS quotes (
    scenario TEXT NOT NULL REFERENCES workspace(scenario), seq INTEGER NOT NULL, id TEXT NOT NULL,
    order_id TEXT NOT NULL, sim_hour DOUBLE PRECISION NOT NULL, total DOUBLE PRECISION NOT NULL,
    body TEXT NOT NULL, PRIMARY KEY(scenario,id)
);
CREATE TABLE IF NOT EXISTS documents (
    scenario TEXT NOT NULL REFERENCES workspace(scenario), seq INTEGER NOT NULL,
    order_id TEXT NOT NULL, name TEXT NOT NULL, status TEXT NOT NULL,
    body TEXT NOT NULL, PRIMARY KEY(scenario,order_id,name)
);
CREATE TABLE IF NOT EXISTS receipts (
    scenario TEXT NOT NULL REFERENCES workspace(scenario), seq INTEGER NOT NULL,
    customer_id TEXT NOT NULL, sim_hour DOUBLE PRECISION NOT NULL, amount DOUBLE PRECISION NOT NULL CHECK(amount>0),
    body TEXT NOT NULL, PRIMARY KEY(scenario,seq)
);
CREATE TABLE IF NOT EXISTS past_shipments (
    scenario TEXT NOT NULL REFERENCES workspace(scenario), seq INTEGER NOT NULL, id TEXT NOT NULL,
    carrier TEXT NOT NULL, start_day INTEGER NOT NULL, delay INTEGER NOT NULL, cost INTEGER NOT NULL,
    body TEXT NOT NULL, PRIMARY KEY(scenario,id)
);
CREATE INDEX IF NOT EXISTS quote_order ON quotes(scenario,order_id);
CREATE INDEX IF NOT EXISTS receipt_customer ON receipts(scenario,customer_id);
CREATE INDEX IF NOT EXISTS past_carrier ON past_shipments(scenario,carrier);
CREATE INDEX IF NOT EXISTS revision_scenario ON revisions(scenario,rev);
CREATE INDEX IF NOT EXISTS orders_customer ON orders(scenario,customer);
CREATE INDEX IF NOT EXISTS schedule_origin ON resources(scenario,origin,destination);
CREATE INDEX IF NOT EXISTS allocation_service ON allocations(scenario,service_id);
CREATE INDEX IF NOT EXISTS event_status ON events(scenario,status,start_hour);

CREATE TABLE IF NOT EXISTS products (
    scenario TEXT NOT NULL REFERENCES workspace(scenario), id TEXT NOT NULL, seq INTEGER NOT NULL,
    name TEXT NOT NULL, customer_id TEXT, body TEXT NOT NULL, PRIMARY KEY(scenario,id),
    FOREIGN KEY(scenario,customer_id) REFERENCES clients(scenario,id)
);
CREATE TABLE IF NOT EXISTS carriers (
    scenario TEXT NOT NULL REFERENCES workspace(scenario), id TEXT NOT NULL, seq INTEGER NOT NULL,
    name TEXT NOT NULL, body TEXT NOT NULL, PRIMARY KEY(scenario,id), UNIQUE(scenario,name)
);
CREATE INDEX IF NOT EXISTS product_customer ON products(scenario,customer_id,name);


CREATE TABLE IF NOT EXISTS agent_actions (
    ticket TEXT PRIMARY KEY, actor TEXT NOT NULL, actor_role TEXT NOT NULL,
    scenario TEXT NOT NULL, lab INTEGER NOT NULL, rev INTEGER NOT NULL,
    sim_hour DOUBLE PRECISION NOT NULL, expires DOUBLE PRECISION NOT NULL,
    action TEXT NOT NULL, description TEXT NOT NULL,
    status TEXT NOT NULL CHECK(status IN ('pending','applied','cancelled','expired')),
    draft BYTEA
);
CREATE INDEX IF NOT EXISTS pending_expiry ON agent_actions(status,expires);
