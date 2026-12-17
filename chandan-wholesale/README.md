# Chandan Rajaniganda Wholesale Website

A full-stack wholesale storefront and admin dashboard built with Node.js, Express and SQLite.

## Features
- Responsive customer storefront and product catalogue
- Search and category filtering
- Cart stored in the customer's browser
- Online order submission and order number tracking
- Admin login with bcrypt password hashing and SQLite-backed sessions
- Admin dashboard: overview, products, orders, customers
- Product create/edit/hide, stock quantities, order status updates
- CSV order export
- SQLite database created automatically in `data/chandan.db`

## Requirements
- Node.js 20 or newer
- npm

## Run locally
1. Copy `.env.example` to `.env`.
2. Change `SESSION_SECRET`, `ADMIN_EMAIL` and `ADMIN_PASSWORD` in `.env` before using the site.
3. Install dependencies: `npm install`
4. Start: `npm start`
5. Open `http://localhost:3000`
6. Admin: `http://localhost:3000/admin`

Default demo credentials if you do not configure `.env`:
- Email: `admin@example.com`
- Password: `ChangeMe123!`

Change these immediately. The initial administrator is created on first startup only. If you change the environment credentials after the admin account already exists, the database account is not automatically overwritten; change the admin password in the database or delete `data/chandan.db` before first production use.

## Before going live
- Replace sample products, descriptions, prices, stock and image URLs in the admin panel.
- Replace the demo email address in `public/index.html` with the real business contact details.
- Set a long random `SESSION_SECRET`, use HTTPS, set `NODE_ENV=production`, and configure a persistent disk for the SQLite database and session store.
- Back up `data/chandan.db` regularly.
- Confirm local legal, product-label, age and distribution requirements for every item you list. Do not list products that cannot legally be sold or distributed.
- Configure real delivery fees, payment collection and customer order-confirmation procedures before accepting live orders. This version records orders but does not connect to a payment gateway or automatically send SMS/email notifications.

## API overview
- `GET /api/products`, `GET /api/categories`
- `POST /api/orders`, `GET /api/orders/track/:code`
- `POST /api/admin/login`, `POST /api/admin/logout`, `GET /api/admin/me`
- Admin product, order and customer endpoints are under `/api/admin/` and require an authenticated session.
