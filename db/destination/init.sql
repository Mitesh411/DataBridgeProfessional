-- Destination Database schema for DataBridge Professional
CREATE DATABASE IF NOT EXISTS destination_db
  CHARACTER SET utf8mb4
  COLLATE utf8mb4_unicode_ci;

USE destination_db;

CREATE TABLE IF NOT EXISTS target_customers (
  id INT NOT NULL PRIMARY KEY,
  customer_name VARCHAR(120) NOT NULL,
  email VARCHAR(180) NOT NULL,
  account_tier VARCHAR(32) NOT NULL DEFAULT 'standard',
  migrated_from VARCHAR(64) NOT NULL DEFAULT 'source_db',
  created_at DATETIME NOT NULL,
  UNIQUE KEY uq_target_customers_email (email)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS target_products (
  id INT NOT NULL PRIMARY KEY,
  sku VARCHAR(64) NOT NULL,
  name VARCHAR(160) NOT NULL,
  price DECIMAL(10, 2) NOT NULL,
  active TINYINT(1) NOT NULL DEFAULT 1,
  UNIQUE KEY uq_target_products_sku (sku)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS target_orders (
  id INT NOT NULL PRIMARY KEY,
  customer_id INT NOT NULL,
  status VARCHAR(32) NOT NULL,
  total_amount DECIMAL(12, 2) NOT NULL,
  ordered_at DATETIME NOT NULL,
  CONSTRAINT fk_target_orders_customer FOREIGN KEY (customer_id) REFERENCES target_customers (id)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS target_order_items (
  id INT NOT NULL PRIMARY KEY,
  order_id INT NOT NULL,
  product_id INT NOT NULL,
  quantity INT NOT NULL,
  line_total DECIMAL(12, 2) NOT NULL,
  CONSTRAINT fk_target_order_items_order FOREIGN KEY (order_id) REFERENCES target_orders (id),
  CONSTRAINT fk_target_order_items_product FOREIGN KEY (product_id) REFERENCES target_products (id)
) ENGINE=InnoDB;
