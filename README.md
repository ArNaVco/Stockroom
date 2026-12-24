# Stockroom: inventory and order management
React, Express, PostgreSQL, Redis, Docker.

## Run
    docker compose up --build
Open http://localhost:3000 and sign in as admin@example.com / ChangeMe123! (local demo only).

## Deploy (Render)
Docker web service from this repo, with DATABASE_URL, REDIS_URL (optional), JWT_SECRET,
ADMIN_EMAIL, ADMIN_PASSWORD (strong, private) and SEED=true for demo data.

## Roles
Staff: view, create orders. Manager: also edit catalogue, approve and complete orders, transfer. Admin: also add users.

## Not yet included
Editing or deleting records, multi-line orders, email or SMS alerts, pagination, login rate limiting, tests.


#To Access

Demo email: admin@gmail.com

Demo password: admin@123
