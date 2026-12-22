# Bechedaw.com — Server API

Backend REST API for **Bechedaw.com**, a verified community buy-and-sell marketplace for pre-owned goods.

## Tech Stack
- **Runtime & Framework:** Node.js, Express.js (v5), TypeScript
- **Database:** MongoDB (native driver with aggregation pipelines)
- **Authentication:** BetterAuth (`better-auth`) + MongoDB Adapter + JWT Plugin (`jose` JWKS verification)
- **Payments:** Stripe Checkout with server-side verification
- **AI Assistant:** Google Gemini API (`@google/genai`)

## Setup & Scripts
1. Copy `.env.example` to `.env` and fill in your `MONGODB_URI`, `BETTER_AUTH_SECRET`, `STRIPE_SECRET_KEY`, and `GEMINI_API_KEY`.
2. Install dependencies: `npm install`
3. Seed initial data (Admin, Seller, Pending Seller, Buyer, Categories, Listings, Orders, Reviews): `npm run seed`
4. Start development server: `npm run dev`
5. Build for production: `npm run build` && `npm start`

## Key API Modules
- `/api/auth/*` — BetterAuth authentication & JWT endpoints
- `/api/users` — Profile management, wishlist, admin user management
- `/api/seller-applications` — Upgrade flow for becoming a verified seller
- `/api/categories` — Marketplace categories (CRUD + listing-attached delete guard)
- `/api/listings` — Search, filter, sort, pagination, seller CRUD, admin moderation
- `/api/orders` — Order lifecycle (pending -> confirmed -> shipped -> delivered / cancelled / refunded)
- `/api/payments` — Stripe checkout session & server-side verification
- `/api/reviews` — Verified buyer reviews (only for delivered orders, once per order)
- `/api/analytics` — MongoDB aggregation pipelines for User, Seller, and Admin dashboards
- `/api/ai/assistant` — Bechedaw AI Shopping Assistant powered by Gemini
- `/api/notifications` — In-app notification feed
