# 🏦 Banking Ledger Service

[![CI](https://github.com/shuvadiproy/banking-ledger-service/actions/workflows/ci.yml/badge.svg)](https://github.com/shuvadiproy/banking-ledger-service/actions/workflows/ci.yml)

A production-grade **Banking REST API** built with **Node.js**, **Express**, and **MongoDB** — featuring **double-entry bookkeeping**, **ACID transactions**, **JWT authentication**, and **Swagger API documentation**.

> Built to demonstrate real-world financial system design, not just CRUD.

---

## ✨ Key Features

| Feature | Description |
|---|---|
| **Double-Entry Bookkeeping** | Every transaction creates both a DEBIT and CREDIT ledger entry — balances are *derived*, never stored |
| **ACID Transactions** | MongoDB sessions guarantee atomicity — all-or-nothing transfers with automatic rollback |
| **Integer Money** | Amounts are integers in minor units (paise) — no floating-point rounding errors, enforced at the schema level |
| **Concurrency-Safe** | Concurrent transfers from the same account trigger a write conflict and retry — overdrafts are impossible even under race conditions |
| **Idempotency** | Unique idempotency keys prevent duplicate transactions, even on network retries — enforced by a unique index, safe under concurrent requests |
| **Immutable Ledger** | Ledger entries cannot be modified or deleted — enforced at the database layer via Mongoose pre-hooks |
| **JWT Auth** | Token-based authentication with HTTP-only cookies and token blacklisting on logout |
| **System User** | Privileged role for injecting initial funds via a separate secured endpoint |
| **Swagger Docs** | Interactive API documentation at `/api-docs` |
| **Email Notifications** | Async email alerts for registration and transfers via Gmail OAuth2 |
| **Integration Tests** | Jest + Supertest against an in-memory MongoDB replica set — covers transfers, idempotency, concurrency races, and ledger immutability |

---

## 🏗️ Architecture

```
banking-ledger-service/
├── server.js                    # Entry point — connects DB & starts server
├── src/
│   ├── app.js                   # Express app — middleware, routes, error handler
│   ├── config/
│   │   ├── db.js                # MongoDB connection
│   │   └── swagger.js           # OpenAPI 3.0 spec
│   ├── controllers/
│   │   ├── auth.controller.js   # Register, login, logout
│   │   ├── account.controller.js    # Create account, get balance
│   │   └── transaction.controller.js # Transfers & initial funding
│   ├── middleware/
│   │   └── auth.middleware.js   # JWT verification + system user gate
│   ├── models/
│   │   ├── user.model.js        # User schema + bcrypt hashing
│   │   ├── account.model.js     # Account schema + balance aggregation
│   │   ├── ledger.model.js      # Immutable ledger entries
│   │   ├── transaction.model.js # Transaction with status tracking
│   │   └── blackList.model.js   # Token blacklist with TTL
│   ├── routes/
│   │   ├── auth.routes.js
│   │   ├── account.routes.js
│   │   └── transaction.routes.js
│   └── services/
│       └── email.service.js     # Nodemailer with Gmail OAuth2
```

---

## 🔄 How a Transfer Works (10-Step Flow)

```
User sends POST /api/transactions with fromAccount, toAccount, amount, idempotencyKey
  │
  ├─ 1. Validate request body + amount (integer minor units) + ownership + currency match
  ├─ 2. Check idempotency key (prevent duplicates)
  ├─ 3. Verify both accounts are ACTIVE
  ├─ 4. Start MongoDB ACID session + touch sender account (forces write conflict between concurrent transfers)
  ├─ 5. Derive sender balance from ledger (inside session — prevents race conditions)
  ├─ 6. Create transaction record (status: PENDING)
  ├─ 7. Create DEBIT ledger entry (sender)
  ├─ 8. Create CREDIT ledger entry (receiver)
  ├─ 9. Mark transaction COMPLETED + commit session
  └─ 10. Send email notification (fire-and-forget)
```

> If any step (6–9) fails, the session is **rolled back** automatically — no partial writes.
> Transient write conflicts (two concurrent transfers from one account) are retried up to 3 times;
> a duplicate idempotency key racing in another request returns that transaction's result instead of an error.

---

## 🔐 Security

- **Helmet** — sets secure HTTP headers (XSS, clickjacking, MIME sniffing protection)
- **CORS** — configurable cross-origin resource sharing
- **JWT + HTTP-only cookies** — tokens are never accessible to client-side JavaScript
- **Token blacklisting** — logout invalidates tokens immediately (with TTL auto-cleanup)
- **Password hashing** — bcrypt with salt rounds
- **Input validation** — amount, account ownership, and self-transfer checks
- **Request size limit** — 10KB JSON body limit
- **Immutable ledger** — financial records cannot be tampered with

---

## 🛠️ Design Decisions

### Why Double-Entry Bookkeeping?
Real banks don't store a "balance" field — they derive it from a ledger. Every transfer creates two entries (DEBIT from sender, CREDIT to receiver). This provides a complete audit trail and makes it mathematically impossible for money to "disappear."

### Why Idempotency Keys?
In distributed systems, network failures can cause retries. Without idempotency, a retry could transfer money twice. The unique key ensures each transfer executes exactly once, regardless of how many times the request is sent.

### Why Immutable Ledger Entries?
In financial systems, you never edit or delete a record — you create a *reversal* entry instead. The Mongoose pre-hooks enforce this at the database layer, not just the application layer.

### Why Derived Balances?
Storing a balance field creates a single point of failure. If the balance and ledger ever disagree, which is correct? By always computing `SUM(credits) - SUM(debits)` from the ledger, the balance is always consistent by definition.

### Why Integer Minor Units?
Floating-point math cannot represent most decimal fractions exactly (`0.1 + 0.2 !== 0.3`), which is unacceptable in a ledger. All amounts are integers in the currency's minor unit (paise for INR), so arithmetic is always exact. Schema validators reject non-integer amounts at the database layer.

### Why Touch the Sender Account Inside the Transaction?
MongoDB transactions use snapshot isolation, not serializability. Two concurrent transfers from the same account would each read a sufficient balance and each insert ledger entries — inserts into different documents never conflict, so both would commit and overdraw the account. Incrementing a `version` field on the sender account inside the session makes the two transactions write to the *same* document, forcing one to abort with a write conflict. The aborted one retries and then correctly sees the insufficient balance.

---

## 🚀 Getting Started

### Prerequisites
- **Node.js** v18+
- **MongoDB Atlas** account (or local MongoDB replica set for transactions)

### Installation

```bash
# Clone the repository
git clone https://github.com/YOUR_USERNAME/banking-ledger-service.git
cd banking-ledger-service

# Install dependencies
npm install

# Create .env file
cp .env.example .env
# Fill in your MongoDB URI, JWT secret, and email credentials
```

### Environment Variables

| Variable | Description |
|---|---|
| `MONGO_URI` | MongoDB Atlas connection string |
| `JWT_SECRET` | Secret key for signing JWT tokens |
| `PORT` | Server port (default: 3000) |
| `NODE_ENV` | `development` or `production` |
| `BASE_URL` | Base URL for Swagger docs |
| `EMAIL_USER` | Gmail address for notifications |
| `CLIENT_ID` | Google OAuth2 client ID |
| `CLIENT_SECRET` | Google OAuth2 client secret |
| `REFRESH_TOKEN` | Google OAuth2 refresh token |

### Run

```bash
# Development (with hot-reload)
npm run dev

# Production
npm start
```

Then open **http://localhost:3000** → redirects to Swagger UI.

### Test

```bash
npm test
```

Runs the Jest integration suite against an **in-memory MongoDB replica set** (no Atlas or local MongoDB needed). Covers auth, token blacklisting, transfers, idempotency (including concurrent requests with the same key), concurrent-transfer overdraft protection, currency mismatches, ledger immutability, and the debits-equal-credits invariant.

---

## 📡 API Endpoints

### Auth
| Method | Endpoint | Description | Auth |
|---|---|---|---|
| POST | `/api/auth/register` | Register a new user | ❌ |
| POST | `/api/auth/login` | Login and get JWT token | ❌ |
| POST | `/api/auth/logout` | Logout and blacklist token | ✅ |

### Accounts
| Method | Endpoint | Description | Auth |
|---|---|---|---|
| POST | `/api/accounts/` | Create a new bank account | ✅ |
| GET | `/api/accounts/` | Get all user's accounts | ✅ |
| GET | `/api/accounts/balance/:id` | Get computed account balance | ✅ |

### Transactions
| Method | Endpoint | Description | Auth |
|---|---|---|---|
| POST | `/api/transactions/` | Transfer money between accounts | ✅ |
| POST | `/api/transactions/system/initial-funds` | Add initial funds (system user only) | ✅ 🔒 |

> Full interactive docs available at `/api-docs`
> All amounts are **integers in minor units** (e.g. `2000` = ₹20.00).

---

## 🧰 Tech Stack

- **Runtime:** Node.js
- **Framework:** Express 5
- **Database:** MongoDB Atlas + Mongoose
- **Auth:** JWT + bcrypt
- **Docs:** Swagger (OpenAPI 3.0)
- **Email:** Nodemailer + Gmail OAuth2
- **Security:** Helmet, CORS
- **Testing:** Jest, Supertest, mongodb-memory-server

---

## 📄 License

MIT
