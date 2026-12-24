CREATE TABLE IF NOT EXISTS users(id SERIAL PRIMARY KEY, email TEXT UNIQUE NOT NULL, hash TEXT NOT NULL,
  role TEXT NOT NULL CHECK(role IN('admin','manager','staff')));
CREATE TABLE IF NOT EXISTS categories(id SERIAL PRIMARY KEY, name TEXT UNIQUE NOT NULL);
CREATE TABLE IF NOT EXISTS suppliers(id SERIAL PRIMARY KEY, name TEXT NOT NULL, email TEXT);
CREATE TABLE IF NOT EXISTS warehouses(id SERIAL PRIMARY KEY, name TEXT UNIQUE NOT NULL);
CREATE TABLE IF NOT EXISTS products(id SERIAL PRIMARY KEY, sku TEXT UNIQUE NOT NULL, name TEXT NOT NULL,
  category_id INT REFERENCES categories, supplier_id INT REFERENCES suppliers,
  price NUMERIC(10,2) NOT NULL CHECK(price>=0), reorder_level INT NOT NULL DEFAULT 10);
CREATE TABLE IF NOT EXISTS stock(product_id INT REFERENCES products, warehouse_id INT REFERENCES warehouses,
  qty INT NOT NULL DEFAULT 0 CHECK(qty>=0), PRIMARY KEY(product_id,warehouse_id));
CREATE TABLE IF NOT EXISTS orders(id SERIAL PRIMARY KEY, type TEXT NOT NULL CHECK(type IN('purchase','sale')),
  product_id INT NOT NULL REFERENCES products, warehouse_id INT NOT NULL REFERENCES warehouses,
  qty INT NOT NULL CHECK(qty>0), total NUMERIC(12,2), created TIMESTAMPTZ DEFAULT now(),
  status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN('pending','approved','completed','cancelled')));
CREATE TABLE IF NOT EXISTS movements(id SERIAL PRIMARY KEY, product_id INT REFERENCES products,
  warehouse_id INT REFERENCES warehouses, change INT, reason TEXT, user_id INT REFERENCES users,
  created TIMESTAMPTZ DEFAULT now());
