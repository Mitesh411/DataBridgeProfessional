-- Source Database schema and synthetic sample data for DataBridge Professional
CREATE DATABASE IF NOT EXISTS source_db
  CHARACTER SET utf8mb4
  COLLATE utf8mb4_unicode_ci;

USE source_db;

CREATE TABLE IF NOT EXISTS customers (
  id INT NOT NULL PRIMARY KEY,
  full_name VARCHAR(120) NOT NULL,
  email VARCHAR(180) NOT NULL,
  tier VARCHAR(32) NOT NULL DEFAULT 'standard',
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE KEY uq_customers_email (email)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS products (
  id INT NOT NULL PRIMARY KEY,
  sku VARCHAR(64) NOT NULL,
  product_name VARCHAR(160) NOT NULL,
  unit_price DECIMAL(10, 2) NOT NULL,
  in_stock TINYINT(1) NOT NULL DEFAULT 1,
  UNIQUE KEY uq_products_sku (sku)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS orders (
  id INT NOT NULL PRIMARY KEY,
  customer_id INT NOT NULL,
  order_status VARCHAR(32) NOT NULL,
  total_amount DECIMAL(12, 2) NOT NULL,
  ordered_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT fk_orders_customer FOREIGN KEY (customer_id) REFERENCES customers (id)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS order_items (
  id INT NOT NULL PRIMARY KEY,
  order_id INT NOT NULL,
  product_id INT NOT NULL,
  quantity INT NOT NULL,
  line_total DECIMAL(12, 2) NOT NULL,
  CONSTRAINT fk_order_items_order FOREIGN KEY (order_id) REFERENCES orders (id),
  CONSTRAINT fk_order_items_product FOREIGN KEY (product_id) REFERENCES products (id)
) ENGINE=InnoDB;

INSERT IGNORE INTO customers (id, full_name, email, tier, created_at) VALUES
  (1, 'Aarav Sharma', 'aarav.sharma@example.com', 'enterprise', '2026-01-10 09:15:00'),
  (2, 'Maya Lin', 'maya.lin@example.com', 'pro', '2026-01-12 14:30:00'),
  (3, 'Lucas Meyer', 'lucas.meyer@example.com', 'standard', '2026-01-18 11:05:00'),
  (4, 'Sofia Alvarez', 'sofia.alvarez@example.com', 'enterprise', '2026-02-02 16:45:00');

INSERT IGNORE INTO products (id, sku, product_name, unit_price, in_stock) VALUES
  (101, 'DB-SYNC-01', 'DataBridge Sync License', 499.00, 1),
  (102, 'DB-AUDIT-02', 'Audit & Compliance Pack', 299.50, 1),
  (103, 'DB-CLI-03', 'Migration CLI Support', 149.00, 1);

INSERT IGNORE INTO orders (id, customer_id, order_status, total_amount, ordered_at) VALUES
  (1001, 1, 'completed', 798.50, '2026-02-10 10:00:00'),
  (1002, 2, 'completed', 499.00, '2026-02-11 15:20:00'),
  (1003, 3, 'pending', 298.00, '2026-02-14 08:40:00'),
  (1004, 4, 'completed', 947.50, '2026-02-20 17:10:00');

INSERT IGNORE INTO order_items (id, order_id, product_id, quantity, line_total) VALUES
  (5001, 1001, 101, 1, 499.00),
  (5002, 1001, 102, 1, 299.50),
  (5003, 1002, 101, 1, 499.00),
  (5004, 1003, 103, 2, 298.00),
  (5005, 1004, 101, 1, 499.00),
  (5006, 1004, 102, 1, 299.50),
  (5007, 1004, 103, 1, 149.00);
